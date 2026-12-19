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
 * A pairing whose confirm call failed can still complete: the flow then ends on it, showing it
 * paired, without `onDone`. The first run counts that as done rather than leave the user in it.
 */
export function endedPaired(step: PairingFlowStep | null, pairings: readonly Pairing[]): boolean {
  return (
    step === "ended" &&
    pairingOutcomes(pairings, new Set()).some((outcome) => outcome.kind === "paired")
  );
}
