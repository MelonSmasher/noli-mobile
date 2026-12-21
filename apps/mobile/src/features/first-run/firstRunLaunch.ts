/** What the launch does about the first run, once it knows enough to decide. */
export type FirstRunLaunch =
  /** Preferences, the stored machines or the share inbox are still loading. */
  | "waiting"
  /** The first run finished on this install before, or the machines can't be read. */
  | "done"
  /** Machines are paired already (an install from before the first run existed): mark it done. */
  | "paired"
  /** A share is waiting: it opens first, and its empty state leads to pairing. */
  | "share"
  /** A fresh install: open the first run. */
  | "show";

export interface FirstRunLaunchInput {
  /** Null until the stored preferences have loaded. */
  readonly firstRunCompleted: boolean | null;
  /** The first read of the stored preferences failed: the first run isn't known to be due. */
  readonly preferencesFailed?: boolean;
  /** `meshHasMachinesAtom`: null until the stored machines are read, "failed" if they can't be. */
  readonly hasMachines: boolean | "failed" | null;
  readonly sharesKnown: boolean;
  readonly pendingShare: boolean;
}

/**
 * Whether this launch opens the first run (section 7 of .noli-port/PORT-PLAN.md). Only a fresh
 * install does: once the first pairing completes, an empty Home leads to the pairing sheet instead.
 * A machine list that can't be read never opens it: Home's empty state still leads to pairing.
 */
export function decideFirstRunLaunch(input: FirstRunLaunchInput): FirstRunLaunch {
  // A first run that finished never waits on the machines: every later launch decides at once.
  if (input.firstRunCompleted === true) return "done";
  // Decided once, so a read that recovers later never opens the first run over a Home in use.
  if (input.preferencesFailed === true) return "done";
  if (input.firstRunCompleted === null || input.hasMachines === null) return "waiting";
  if (input.hasMachines === "failed") return "done";
  if (input.hasMachines) return "paired";
  if (!input.sharesKnown) return "waiting";
  return input.pendingShare ? "share" : "show";
}

/** Whether the splash still waits for the first route. */
export function firstRunHoldsSplash(input: {
  readonly decision: FirstRunLaunch;
  readonly routed: boolean;
}): boolean {
  return input.decision === "waiting" || (input.decision === "show" && !input.routed);
}

/** A launch that a link, a notification or a share already took elsewhere keeps its route. */
export function launchShowsHomeOnly(
  routes: ReadonlyArray<{ readonly name: string }> | undefined,
): boolean {
  return routes?.length === 1 && routes[0]?.name === "Home";
}
