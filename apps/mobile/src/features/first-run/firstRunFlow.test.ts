import { describe, expect, it } from "vite-plus/test";

import type { NodeStatus, Pairing } from "../../../modules/noli-mesh";
import { flowStepOf, pairingOutcomes, pairingStep } from "../mesh/pairing";
import { nodeStage } from "../mesh/stage";
import type { MeshMachineRow } from "../mesh/machine-list";
import {
  endedDoneGoes,
  FIRST_RUN_STEPS,
  pairedDuringFirstRun,
  pairedMachineCount,
  railIndex,
} from "./firstRunSteps";

const REQUEST = "1".repeat(64);

const pairing = (state: Pairing["state"]): Pairing => ({
  request_id: REQUEST,
  peer_id: "peer-a",
  instance_id: "a".repeat(64),
  name: "studio",
  direction: "outgoing",
  code: "0123-4567-89ab-cdef",
  state,
  expires_ms: 120_000,
  error: null,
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

/**
 * What the rail shows as the native node reports each status, the way PairingFlow reads them: the
 * steps past Tailscale's sign-in need a real tailnet, so a scripted node stands in for one.
 */
function railThrough(
  script: ReadonlyArray<{
    readonly status: NodeStatus | null;
    readonly started?: boolean;
    readonly confirmed?: boolean;
  }>,
): string[] {
  let rail = 0;
  return script.map(({ status: snapshot, started = false, confirmed = false }) => {
    const step = pairingStep({
      stage: nodeStage({ status: snapshot, startFailure: null, network: "available" }),
      outcomes: pairingOutcomes(snapshot?.pairings ?? [], new Set()),
      started: started ? new Set([REQUEST]) : new Set(),
      confirmed: confirmed ? REQUEST : null,
    });
    rail = railIndex(flowStepOf(step), rail);
    return FIRST_RUN_STEPS[rail] ?? "done";
  });
}

describe("the first run over a scripted Mesh node", () => {
  it("walks section 7's steps from joining the tailnet to a confirmed pairing", () => {
    expect(
      railThrough([
        { status: null },
        { status: status({ state: "starting" }) },
        { status: status({ state: "needs_login", auth_url: "https://login.example/a" }) },
        { status: status({ state: "needs_approval" }) },
        { status: status({ state: "online" }) },
        { status: status({ pairings: [pairing("pending")] }), started: true },
        { status: status({ pairings: [pairing("approved")] }), started: true },
        { status: status({ pairings: [pairing("approved")] }), started: true, confirmed: true },
        { status: status({ pairings: [pairing("complete")] }), started: true, confirmed: true },
      ]),
    ).toEqual(["mesh", "mesh", "mesh", "mesh", "pick", "approve", "confirm", "confirm", "done"]);
  });

  it("holds the rail where it was when a pairing expires, and goes back to picking after", () => {
    expect(
      railThrough([
        { status: status({ state: "online" }) },
        { status: status({ pairings: [pairing("pending")] }), started: true },
        { status: status({ pairings: [pairing("expired")] }), started: true },
        { status: status({ pairings: [] }) },
      ]),
    ).toEqual(["pick", "approve", "approve", "pick"]);
  });

  it("counts a pairing that completed though its confirm call failed as done", () => {
    // The confirm never reached Mesh Core here, so the flow has no confirmed pairing: it ends on
    // the pairing instead of reporting done, and the first run still finishes.
    const pairings = [pairing("complete")];
    const step = pairingStep({
      stage: nodeStage({ status: status({ pairings }), startFailure: null, network: "available" }),
      outcomes: pairingOutcomes(pairings, new Set()),
      started: new Set([REQUEST]),
      confirmed: null,
    });
    expect(flowStepOf(step)).toBe("ended");
    expect(pairedDuringFirstRun(pairings, 0)).toBe(true);
  });

  it("finishes when a machine shows up paired after Back left a confirm under way", () => {
    // The flow that confirmed is gone, so nothing reports done; the machine list does.
    const row = (kind: "settingUp" | "denied"): MeshMachineRow =>
      ({ instanceId: "a".repeat(64), name: "studio", state: { kind } }) as MeshMachineRow;
    expect(pairedDuringFirstRun([], pairedMachineCount([row("settingUp")], 0))).toBe(true);
    expect(pairedDuringFirstRun([], pairedMachineCount([], 1))).toBe(true);
    // A machine that denied this phone was never paired with it.
    expect(pairedDuringFirstRun([], pairedMachineCount([row("denied")], 0))).toBe(false);
    expect(pairedDuringFirstRun([pairing("expired")], 0)).toBe(false);
    expect(pairedDuringFirstRun([pairing("rejected")], 0)).toBe(false);
    expect(pairedDuringFirstRun([pairing("approved")], 0)).toBe(false);
  });

  it("sends the ended panel's Done on to Chats once paired, and back to the machine list otherwise", () => {
    expect(endedDoneGoes({ kind: "paired", pairing: pairing("complete") })).toBe("chats");
    expect(endedDoneGoes({ kind: "expired", pairing: pairing("expired") })).toBe("machines");
    expect(endedDoneGoes({ kind: "cancelled", pairing: pairing("rejected") })).toBe("machines");
    expect(endedDoneGoes({ kind: "failed", pairing: pairing("error"), reason: null })).toBe(
      "machines",
    );
  });
});
