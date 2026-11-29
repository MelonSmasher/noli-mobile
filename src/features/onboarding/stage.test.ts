import { MeshError, type NodeStatus, type StatusSnapshot } from "../../../modules/noli-runtime";
import { nodeStage, NODE_PILL } from "./stage";

const status = (overrides: Partial<NodeStatus>): StatusSnapshot => ({
  seq: "1",
  status: {
    enabled: true,
    state: "starting",
    auth_url: null,
    error: null,
    instance_id: "a".repeat(64),
    name: "Pixel",
    peers: [],
    servers: [],
    controllers: [],
    pairings: [],
    ...overrides,
  },
});

const AUTH = "https://login.tailscale.com/a/abc123";

describe("nodeStage", () => {
  it("is starting until a snapshot arrives, and startFailed when start rejected", () => {
    expect(nodeStage({ snapshot: null, startError: null, network: "unknown" })).toEqual({
      kind: "starting",
    });
    const error = new MeshError("key_locked", "keychain locked");
    expect(nodeStage({ snapshot: null, startError: error, network: "available" })).toEqual({
      kind: "startFailed",
      error,
    });
  });

  it("keeps a failed start over a valid node status until a start succeeds", () => {
    // The node opened but the Rust client didn't (`start` rejects, status streams).
    const error = new MeshError("client_error", '{"code":"client.runtime"}');
    expect(
      nodeStage({ snapshot: status({ state: "online" }), startError: error, network: "available" }),
    ).toEqual({ kind: "startFailed", error });
    expect(
      nodeStage({ snapshot: status({ state: "online" }), startError: null, network: "available" })
        .kind,
    ).toBe("online");
  });

  it("maps every Mesh Core state to its own stage", () => {
    const cases: [Partial<NodeStatus>, string][] = [
      [{ enabled: false, state: "disabled" }, "off"],
      [{ state: "starting" }, "starting"],
      [{ state: "needs_login", auth_url: AUTH }, "signIn"],
      [{ state: "needs_approval" }, "approval"],
      [{ state: "policy_requires_logs", error: "flow logs required" }, "policy"],
      [{ state: "error", error: "control unreachable" }, "failed"],
      [{ state: "suspended" }, "suspended"],
      [{ state: "online" }, "online"],
    ];
    for (const [overrides, kind] of cases) {
      expect(
        nodeStage({ snapshot: status(overrides), startError: null, network: "available" }).kind,
      ).toBe(kind);
    }
  });

  it("keeps the sign-in link, and waits for one when Tailscale hasn't sent it", () => {
    expect(
      nodeStage({
        snapshot: status({ state: "needs_login", auth_url: AUTH }),
        startError: null,
        network: "available",
      }),
    ).toEqual({ kind: "signIn", authUrl: AUTH });
    expect(
      nodeStage({
        snapshot: status({ state: "needs_login" }),
        startError: null,
        network: "unknown",
      }),
    ).toEqual({ kind: "signIn", authUrl: null });
  });

  it("supports both tailnet settings: sign-in straight to online, or through approval", () => {
    // NeedsMachineAuth → needs_approval; a tailnet without device approval goes straight to Running → online.
    const withApproval = ["needs_login", "needs_approval", "online"] as const;
    const without = ["needs_login", "online"] as const;
    for (const path of [withApproval, without]) {
      const kinds = path.map(
        (state) =>
          nodeStage({ snapshot: status({ state }), startError: null, network: "available" }).kind,
      );
      expect(kinds.at(-1)).toBe("online");
      expect(kinds.includes("approval")).toBe(path.length === 3);
    }
  });

  it("explains a missing network while not yet online, never once online or off", () => {
    for (const state of ["starting", "needs_login", "needs_approval", "error"] as const) {
      expect(
        nodeStage({ snapshot: status({ state }), startError: null, network: "unavailable" }).kind,
      ).toBe("networkUnavailable");
    }
    expect(
      nodeStage({ snapshot: status({ state: "online" }), startError: null, network: "unavailable" })
        .kind,
    ).toBe("online");
    expect(
      nodeStage({
        snapshot: status({ enabled: false, state: "disabled" }),
        startError: null,
        network: "unavailable",
      }).kind,
    ).toBe("off");
  });

  it("carries Mesh Core's IPv4 warning while online, verbatim", () => {
    const warning =
      "3 tailnet devices have no IPv4 address; Noli Mesh needs Tailscale IPv4 enabled";
    expect(
      nodeStage({
        snapshot: status({ state: "online", error: warning }),
        startError: null,
        network: "available",
      }),
    ).toEqual({ kind: "online", warning });
  });

  it("never labels a failure as connected or in progress", () => {
    expect(NODE_PILL.failed.kind).toBe("connectionFailed");
    expect(NODE_PILL.policy.kind).toBe("connectionFailed");
    expect(NODE_PILL.startFailed.kind).toBe("connectionFailed");
    expect(NODE_PILL.signIn.kind).toBe("needsSignIn");
    expect(NODE_PILL.approval.kind).toBe("awaitingApproval");
  });
});
