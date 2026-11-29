import type { MeshPeer, PairedServer } from "@melonsmasher/noli-contracts";

import type {
  MachineConnection,
  MachinesSnapshot,
  NodeStatus,
} from "../../../modules/noli-runtime";
import { machineList, machineStatus } from "./machines";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

const server = (instance_id: string, name: string, peer_id: string): PairedServer => ({
  instance_id,
  name,
  peer_id,
});
const peer = (overrides: Partial<MeshPeer>): MeshPeer => ({
  peer_id: "n1",
  instance_id: A,
  name: "studio",
  online: true,
  paired: false,
  ...overrides,
});
const status = (overrides: Partial<NodeStatus>): NodeStatus => ({
  enabled: true,
  state: "online",
  auth_url: null,
  error: null,
  instance_id: "f".repeat(64),
  name: "Pixel",
  peers: [],
  servers: [],
  controllers: [],
  pairings: [],
  ...overrides,
});
const machines = (entries: [string, MachineConnection][]): MachinesSnapshot => ({
  revision: "1",
  machines: entries.map(([id, connection]) => ({ id, label: id, connection })),
});

describe("machineStatus", () => {
  it("is Connected only once the facade connected", () => {
    expect(machineStatus("studio", undefined, true, false).status.kind).toBe("connecting");
    expect(
      machineStatus("studio", { state: "connecting", attempt: 1, stage: "mesh" }, true, false)
        .status.kind,
    ).toBe("connecting");
    expect(
      machineStatus(
        "studio",
        { state: "connected", method: "paired_key", serverId: "s1", sessionId: "1", features: [] },
        true,
        false,
      ).status.kind,
    ).toBe("connected");
  });

  it("calls a retry after failures Reconnecting", () => {
    expect(
      machineStatus("studio", { state: "connecting", attempt: 3, stage: "handshake" }, true, false)
        .status.kind,
    ).toBe("reconnecting");
    const lost: MachineConnection = {
      state: "reconnecting",
      attempt: 1,
      code: "connection_lost",
      reason: "closed",
      retryInMs: 2000,
    };
    expect(machineStatus("studio", lost, true, false)).toEqual({
      status: { kind: "reconnecting" },
      note: "closed",
    });
  });

  it("shows a machine that isn't answering as sleeping, saying only its running Noli makes it reachable", () => {
    const unreachable: MachineConnection = {
      state: "reconnecting",
      attempt: 2,
      code: "server_unreachable",
      reason: "no route",
      retryInMs: 8000,
    };
    const result = machineStatus("studio", unreachable, true, false);
    expect(result.status.kind).toBe("sleeping");
    expect(result.note).toMatch(/only while its Noli app or noli-server is running/);
    expect(result.note).toMatch(/can't wake it/);
  });

  it("never calls mesh.unavailable Sleeping: a revoke at CONNECT looks the same", () => {
    const ambiguous: MachineConnection = {
      state: "reconnecting",
      attempt: 2,
      code: "mesh.unavailable",
      reason: "dial failed",
      retryInMs: 8000,
    };
    const result = machineStatus("studio", ambiguous, true, false);
    expect(result.status.kind).not.toBe("sleeping");
    expect(result.status.kind).not.toBe("revoked");
    expect(result.note).toMatch(/^Not answering: studio may be off or asleep/);
    expect(result.note).toMatch(/may have revoked this phone/);
    expect(result.note).toMatch(/Start Noli there/);
    expect(result.note).toMatch(/forget studio here and pair again/);
  });

  it("treats terminal failures as terminal states, never as Reconnecting", () => {
    const failed = (code: string): MachineConnection => ({ state: "failed", code, reason: "r" });
    expect(machineStatus("studio", failed("session_revoked"), true, false).status.kind).toBe(
      "revoked",
    );
    expect(machineStatus("studio", failed("credential_ended"), true, false).status.kind).toBe(
      "revoked",
    );
    expect(machineStatus("studio", failed("unauthenticated"), true, false).status.kind).toBe(
      "revoked",
    );
    // Mesh Core: the server refused this phone at CONNECT.
    expect(machineStatus("studio", failed("mesh.denied"), true, false).status.kind).toBe("revoked");
    const server = machineStatus("studio", failed("server_update_required"), true, false);
    expect(server.status.kind).toBe("updateRequired");
    expect(server.note).toMatch(/^Update Noli on studio/);
    const client = machineStatus("studio", failed("client_update_required"), true, false);
    expect(client.status.kind).toBe("updateRequired");
    expect(client.note).toMatch(/^Update this app/);
    expect(machineStatus("studio", failed("protocol_error"), true, false)).toEqual({
      status: { kind: "connectionFailed" },
      note: "r",
    });
  });

  it("says offline when this phone's node isn't connected, whatever the facade last said", () => {
    expect(
      machineStatus(
        "studio",
        { state: "connected", method: "x", serverId: "s1", sessionId: "1", features: [] },
        false,
        false,
      ).status.kind,
    ).toBe("offline");
    // The mobile client waits for a wakeup in `failed`: still Offline, not a failure.
    expect(
      machineStatus(
        "studio",
        { state: "failed", code: "mesh.offline", reason: "Tailscale is offline" },
        true,
        false,
      ).status.kind,
    ).toBe("offline");
  });

  it("puts a changed key above everything else", () => {
    const result = machineStatus(
      "studio",
      { state: "connected", method: "x", serverId: "s1", sessionId: "1", features: [] },
      true,
      true,
    );
    expect(result.status.kind).toBe("keyChanged");
    expect(result.note).toMatch(/different key/);
  });
});

describe("machineList", () => {
  it("lists paired machines with their facade connection, matched by instance id", () => {
    const list = machineList(
      status({
        servers: [server(B, "laptop", "n2"), server(A, "studio", "n1")],
        peers: [
          peer({ instance_id: A, paired: true }),
          peer({ peer_id: "n2", instance_id: B, name: "laptop", paired: true }),
        ],
      }),
      machines([
        [
          A,
          {
            state: "connected",
            method: "paired_key",
            serverId: "s1",
            sessionId: "1",
            features: [],
          },
        ],
        [B, { state: "failed", code: "session_revoked", reason: "revoked" }],
      ]),
    );
    expect(list.paired.map((m) => [m.name, m.status.kind])).toEqual([
      ["laptop", "revoked"],
      ["studio", "connected"],
    ]);
    expect(list.discovered).toEqual([]);
  });

  it("offers only online, unpaired Noli servers for pairing", () => {
    const list = machineList(
      status({
        servers: [server(A, "studio", "n1")],
        peers: [
          peer({ instance_id: A, paired: true }),
          peer({ peer_id: "n2", instance_id: B, name: "laptop" }),
          peer({ peer_id: "n3", instance_id: C, name: "nas", online: false }),
          peer({ peer_id: "n4", instance_id: "", name: "printer" }),
        ],
      }),
      null,
    );
    expect(list.discovered.map((m) => m.name)).toEqual(["laptop"]);
    expect(list.discovered[0]).toMatchObject({ instanceId: B, peerId: "n2", replaces: null });
  });

  it("flags Key changed when the paired machine's node or name answers with a new key", () => {
    // Same tailnet node, new Noli key (Noli reset there).
    const sameNode = machineList(
      status({
        servers: [server(A, "studio", "n1")],
        peers: [peer({ peer_id: "n1", instance_id: B, name: "studio" })],
      }),
      machines([
        [A, { state: "connected", method: "x", serverId: "s1", sessionId: "1", features: [] }],
      ]),
    );
    expect(sameNode.paired[0]?.status.kind).toBe("keyChanged");
    expect(sameNode.discovered[0]?.replaces).toBe("studio");

    // A renamed server reusing the old name on a new node, with a new key.
    const sameName = machineList(
      status({
        servers: [server(A, "studio", "n1")],
        peers: [peer({ peer_id: "n9", instance_id: C, name: "studio" })],
      }),
      null,
    );
    expect(sameName.paired[0]?.status.kind).toBe("keyChanged");
    expect(sameName.discovered[0]).toMatchObject({ instanceId: C, replaces: "studio" });
  });

  it("does not flag a key change from offline peers that share the name", () => {
    const list = machineList(
      status({
        servers: [server(A, "studio", "n1")],
        peers: [
          peer({ peer_id: "n1", instance_id: A, name: "studio", online: false, paired: true }),
          peer({ peer_id: "n9", instance_id: C, name: "studio", online: false }),
        ],
      }),
      null,
    );
    expect(list.paired[0]?.status.kind).not.toBe("keyChanged");
    expect(list.discovered).toEqual([]);
  });

  it("does not flag a key change while the pinned key itself answers", () => {
    const list = machineList(
      status({
        servers: [server(A, "studio", "n1")],
        peers: [
          peer({ instance_id: A, paired: true }),
          peer({ peer_id: "n9", instance_id: C, name: "studio" }),
        ],
      }),
      null,
    );
    expect(list.paired[0]?.status.kind).toBe("connecting");
  });
});
