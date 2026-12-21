import { describe, expect, it } from "vite-plus/test";

import type { NodeStatus } from "../../../modules/noli-mesh";
import { nodeStage, stageCopy, stateResetCopy } from "./stage";

const status = (overrides: Partial<NodeStatus>): NodeStatus => ({
  enabled: true,
  state: "starting",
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

const AUTH = "https://login.tailscale.com/a/abc123";

describe("the phone's node stage", () => {
  it("is starting until a status arrives, and a failed start stands over any status", () => {
    expect(nodeStage({ status: null, startFailure: null, network: "unknown" })).toEqual({
      kind: "starting",
    });
    const failure = { code: "key_locked", detail: "keychain locked" };
    expect(
      nodeStage({
        status: status({ state: "online" }),
        startFailure: failure,
        network: "available",
      }),
    ).toEqual({ kind: "startFailed", failure });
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
    const kinds = cases.map(
      ([overrides]) =>
        nodeStage({ status: status(overrides), startFailure: null, network: "available" }).kind,
    );
    expect(kinds).toEqual(cases.map(([, kind]) => kind));
  });

  it("keeps the sign-in link, or waits for one", () => {
    expect(
      nodeStage({
        status: status({ state: "needs_login", auth_url: AUTH }),
        startFailure: null,
        network: "available",
      }),
    ).toEqual({ kind: "signIn", authUrl: AUTH });
    expect(
      nodeStage({
        status: status({ state: "needs_login" }),
        startFailure: null,
        network: "unknown",
      }),
    ).toEqual({ kind: "signIn", authUrl: null });
  });

  it("explains a missing network short of online, but not once online or while off", () => {
    const stageWithoutNetwork = (overrides: Partial<NodeStatus>) =>
      nodeStage({ status: status(overrides), startFailure: null, network: "unavailable" }).kind;
    expect(
      (["starting", "needs_login", "needs_approval", "error"] as const).map((state) =>
        stageWithoutNetwork({ state }),
      ),
    ).toEqual(Array(4).fill("networkUnavailable"));
    expect(stageWithoutNetwork({ state: "online" })).toBe("online");
    expect(stageWithoutNetwork({ enabled: false, state: "disabled" })).toBe("off");
  });

  it("carries Mesh Core's own words: an online warning and a failure's reason", () => {
    const warning = "3 tailnet devices have no IPv4 address";
    const online = nodeStage({
      status: status({ state: "online", error: warning }),
      startFailure: null,
      network: "available",
    });
    expect(online).toEqual({ kind: "online", warning });
    expect(stageCopy(online, "phone").detail).toBe(warning);
    expect(stageCopy({ kind: "failed", detail: "boom" }, null).detail).toBe("boom");
  });

  it("names the phone where the tailnet admin must approve it", () => {
    expect(stageCopy({ kind: "approval" }, "phone").body).toContain("approve phone");
    expect(stageCopy({ kind: "approval" }, null).body).toContain("approve this device");
  });

  it("explains each state reset and what follows", () => {
    expect(stateResetCopy("protected_key_missing")).toMatch(/new identity.*pair them again/);
  });
});
