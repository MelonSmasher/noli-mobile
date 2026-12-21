import type { Pairing } from "../../../modules/noli-mesh";
import type { MeshMachineRow } from "../mesh/machine-list";
import { pairingOutcomes, type PairingFlowStep, type PairingOutcome } from "../mesh/pairing";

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
export function railIndex(step: PairingFlowStep, previous: number): number {
  switch (step) {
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
 * The rail's lit keys for its index. Waiting for approval is comparing emoji too (the machine's
 * prompt shows the same ones), so both of those steps light together.
 */
export function railLit(index: number): readonly number[] {
  return index === 4 ? [3, 4] : [index];
}

/**
 * Whether a machine got paired while the first run was open, however its flow ended (a confirm
 * that failed but completed, or one out when Back left the flow). The first run opens with none
 * paired, so any is this run's: a completed pairing, or `machines` from `pairedMachineCount`.
 */
export function pairedDuringFirstRun(pairings: readonly Pairing[], machines: number): boolean {
  return (
    machines > 0 ||
    pairingOutcomes(pairings, new Set()).some((outcome) => outcome.kind === "paired")
  );
}

/**
 * Paired machines in Settings' list of Mesh machines, plus the servers the node reports paired.
 * A machine that denied this phone doesn't count: it was never paired with it.
 */
export function pairedMachineCount(rows: readonly MeshMachineRow[], servers: number): number {
  return rows.filter((row) => row.state.kind !== "denied").length + servers;
}

/** Where the ended panel's Done goes in the first run: on to Chats once paired, else back to the list. */
export function endedDoneGoes(outcome: PairingOutcome): "chats" | "machines" {
  return outcome.kind === "paired" ? "chats" : "machines";
}
