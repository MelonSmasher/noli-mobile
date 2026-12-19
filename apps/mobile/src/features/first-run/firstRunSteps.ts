import type { Pairing } from "../../../modules/noli-mesh";
import { pairingOutcomes, type PairingFlowStep } from "../mesh/pairing";

/** The first run's steps, in the order of section 7 of .noli-port/PORT-PLAN.md. */
export const FIRST_RUN_STEPS = [
  "welcome",
  "mesh",
  "pick",
  "compare",
  "approve",
  "confirm",
] as const;
export type FirstRunStep = (typeof FIRST_RUN_STEPS)[number];

/**
 * Where the step rail stands for what the pairing flow reports (`PairingFlow`'s `onStep`): the
 * index of the current step, or past the last once the pairing is done. The emoji show from the
 * moment a pairing starts and are compared while the machine approves, so waiting for approval
 * has comparing behind it. A pairing that ended leaves the rail where it was.
 */
export function railIndex(step: PairingFlowStep | "welcome", previous: number): number {
  switch (step) {
    case "welcome":
      return 0;
    case "node":
      return 1;
    case "pick":
      return 2;
    case "approve":
      return 4;
    case "confirm":
      return 5;
    case "ended":
      return previous;
    case "done":
      return FIRST_RUN_STEPS.length;
  }
}

/**
 * Whether a machine got paired while the first run was open, however its flow ended. The first run
 * opens only with none paired, so any is this run's: a pairing whose confirm call failed but that
 * completed anyway (the flow then ends showing it paired, without `onDone`), or one confirmed just
 * before Back left the flow. The first run then counts as done rather than leave the user in it.
 */
export function pairedDuringFirstRun(pairings: readonly Pairing[], machines: number): boolean {
  return (
    machines > 0 ||
    pairingOutcomes(pairings, new Set()).some((outcome) => outcome.kind === "paired")
  );
}
