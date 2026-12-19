import { describe, expect, it } from "vite-plus/test";

import type { NodeStatus, Pairing } from "../../../modules/noli-mesh";
import { flowStepOf, pairingOutcomes, pairingStep } from "../mesh/pairing";
import { nodeStage } from "../mesh/stage";
import { endedPaired, FIRST_RUN_STEPS, railIndex } from "./firstRunSteps";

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
  let rail = railIndex("welcome", 0);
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
    // The confirm never reached Mesh Core here, so the flow has no confirmed pairing and ends on
    // it instead of reporting done; the first run still finishes on it.
    const ended = (state: Pairing["state"]) => {
      const pairings = [pairing(state)];
      const step = pairingStep({
        stage: nodeStage({
          status: status({ pairings }),
          startFailure: null,
          network: "available",
        }),
        outcomes: pairingOutcomes(pairings, new Set()),
        started: new Set([REQUEST]),
        confirmed: null,
      });
      return endedPaired(flowStepOf(step), pairings);
    };
    expect(ended("complete")).toBe(true);
    expect(ended("expired")).toBe(false);
    expect(ended("rejected")).toBe(false);
  });
});
