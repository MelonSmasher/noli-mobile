import { describe, expect, it } from "vite-plus/test";

import type { MeshPeer, NodeStatus, Pairing } from "../../../modules/noli-mesh";
import {
  countdown,
  pairingOutcomes,
  pairingStep,
  pickerList,
  requestIdOf,
  type PairingOutcome,
} from "./pairing";
import type { NodeStage } from "./stage";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const NONE: ReadonlySet<string> = new Set();
const ONLINE: NodeStage = { kind: "online", warning: null };

const pairing = (overrides: Partial<Pairing>): Pairing => ({
  request_id: "1".repeat(64),
  peer_id: "peer-a",
  instance_id: A,
  name: "studio",
  direction: "outgoing",
  code: "0123-4567-89ab-cdef",
  state: "pending",
  expires_ms: 120_000,
  error: null,
  ...overrides,
});

const peer = (overrides: Partial<MeshPeer>): MeshPeer => ({
  peer_id: "peer-a",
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
  name: "phone",
  peers: [],
  servers: [],
  controllers: [],
  pairings: [],
  ...overrides,
});

const kinds = (outcomes: readonly PairingOutcome[]) => outcomes.map((outcome) => outcome.kind);

describe("pairing outcomes", () => {
  it("tells each ending apart: paired, expired, failed with its reason, cancelled here", () => {
    expect(kinds(pairingOutcomes([pairing({ state: "complete" })], NONE))).toEqual(["paired"]);
    expect(kinds(pairingOutcomes([pairing({ state: "expired" })], NONE))).toEqual(["expired"]);
    expect(kinds(pairingOutcomes([pairing({ state: "rejected" })], NONE))).toEqual(["cancelled"]);
    expect(
      pairingOutcomes(
        [pairing({ state: "error", error: "pairing closed before completion" })],
        NONE,
      ),
    ).toEqual([
      expect.objectContaining({ kind: "failed", reason: "pairing closed before completion" }),
    ]);
  });

  it("shows one per machine: the active pairing over an ended one, else the newest", () => {
    const old = pairing({ request_id: "a1", state: "expired", expires_ms: 1 });
    const retry = pairing({ request_id: "a2", state: "approved", expires_ms: 2 });
    const newer = pairing({ request_id: "a3", state: "error", expires_ms: 3 });
    expect(kinds(pairingOutcomes([old, retry], NONE))).toEqual(["active"]);
    expect(kinds(pairingOutcomes([old, newer], NONE))).toEqual(["failed"]);
  });

  it("drops a dismissed ending but never an active pairing", () => {
    const ended = pairing({ state: "expired" });
    expect(pairingOutcomes([ended], new Set([ended.request_id]))).toEqual([]);
    const active = pairing({ state: "approved" });
    expect(pairingOutcomes([active], new Set([active.request_id]))).toHaveLength(1);
  });
});

describe("the comparison window", () => {
  it("counts the 120 s down in m:ss and ends at zero", () => {
    expect(countdown(120_000, 0)).toBe("2:00");
    expect(countdown(120_000, 61_000)).toBe("0:59");
    expect(countdown(120_000, 119_001)).toBe("0:01");
    expect(countdown(120_000, 120_000)).toBeNull();
  });
});

describe("the request a pairing start returns", () => {
  it("reads the request id from the pairing, and nothing from anything else", () => {
    expect(requestIdOf(JSON.stringify(pairing({ request_id: "r1" })))).toBe("r1");
    expect(requestIdOf("not json")).toBeNull();
    expect(requestIdOf(JSON.stringify({ request_id: 7 }))).toBeNull();
  });
});

describe("the machine picker", () => {
  it("lists paired machines with their presence, then unpaired Noli machines found online", () => {
    const list = pickerList(
      status({
        servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
        peers: [
          peer({ paired: true }),
          peer({ peer_id: "peer-b", instance_id: B, name: "laptop" }),
          peer({ peer_id: "peer-c", instance_id: C, name: "away", online: false }),
          peer({ peer_id: "peer-d", instance_id: "", name: "not noli" }),
        ],
      }),
    );
    expect(list.paired).toEqual([{ instanceId: A, name: "studio", online: true }]);
    expect(list.discovered).toEqual([
      { instanceId: B, peerId: "peer-b", name: "laptop", replaces: null },
    ]);
  });

  it("warns when a paired machine's name or device answers with a new key", () => {
    const list = pickerList(
      status({
        servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
        peers: [peer({ instance_id: B, paired: false })],
      }),
    );
    expect(list.paired).toEqual([{ instanceId: A, name: "studio", online: null }]);
    expect(list.discovered).toEqual([
      { instanceId: B, peerId: "peer-a", name: "studio", replaces: "studio" },
    ]);
  });

  it("does not warn while the paired key itself still answers", () => {
    const list = pickerList(
      status({
        servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
        peers: [peer({ paired: true }), peer({ peer_id: "peer-b", instance_id: B })],
      }),
    );
    expect(list.discovered[0]?.replaces).toBeNull();
  });
});

describe("the pairing flow", () => {
  const step = (
    outcomes: readonly PairingOutcome[],
    options: { stage?: NodeStage; started?: string[]; confirmed?: string | null } = {},
  ) =>
    pairingStep({
      stage: options.stage ?? ONLINE,
      outcomes,
      started: new Set(options.started ?? []),
      confirmed: options.confirmed ?? null,
    }).step;

  it("shows the node until it is online, then the machines", () => {
    expect(step([], { stage: { kind: "signIn", authUrl: null } })).toBe("node");
    expect(step([], { stage: { kind: "off" } })).toBe("node");
    expect(step([])).toBe("pick");
  });

  it("compares while a pairing is under way, whatever the node does meanwhile", () => {
    const active = pairingOutcomes([pairing({ state: "pending" })], NONE);
    expect(step(active)).toBe("compare");
    expect(step(active, { stage: { kind: "suspended" } })).toBe("compare");
  });

  it("shows how a pairing it started ended, but not one from before it opened", () => {
    const expired = pairingOutcomes([pairing({ request_id: "r1", state: "expired" })], NONE);
    expect(step(expired)).toBe("pick");
    expect(step(expired, { started: ["r1"] })).toBe("ended");
  });

  it("is done once the pairing it confirmed completes, and not on a failure", () => {
    const complete = pairingOutcomes([pairing({ request_id: "r1", state: "complete" })], NONE);
    expect(step(complete, { started: ["r1"], confirmed: "r1" })).toBe("done");
    const failed = pairingOutcomes([pairing({ request_id: "r1", state: "error" })], NONE);
    expect(step(failed, { started: ["r1"], confirmed: "r1" })).toBe("ended");
  });
});
