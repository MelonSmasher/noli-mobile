import { MeshError } from "../../../modules/noli-runtime";
import { describeProblem, type MeshAction, type Problem } from "./problems";
import type { CacheLeftovers } from "./recovery";

/** One step of a destructive action: done, or failed with the runtime's rejection. */
export type StepResult = { readonly ok: true } | { readonly ok: false; readonly error: unknown };

/**
 * What a forget or reset did, stated without overclaiming: what is gone from
 * this phone, what stays (grants on servers, remote threads), and what the
 * user still has to do elsewhere.
 */
export interface RecoveryOutcome {
  readonly tone: "ok" | "warn" | "bad";
  readonly title: string;
  readonly erased: readonly string[];
  readonly kept: readonly string[];
  readonly next: readonly string[];
  readonly problems: readonly Problem[];
}

const failed = (action: MeshAction, step: StepResult): Problem[] =>
  step.ok ? [] : [describeProblem(action, step.error)];

const code = (step: StepResult) =>
  !step.ok && step.error instanceof MeshError ? step.error.code : null;

export interface ForgetSteps {
  readonly machine: string;
  /** The runtime's forget: this phone's pin. */
  readonly pin: StepResult;
  /**
   * Whether the pin is gone, read back from the node's status after the call:
   * the core can remove it and still report a failure (a save that committed
   * before its sync failed), or fail before touching it.
   */
  readonly unpaired: boolean;
  /** This server's cached threads and drafts on the phone; null when the pin step stopped it. */
  readonly cache: StepResult | null;
}

/**
 * Forget never revokes: the server keeps this phone's grant until it is
 * revoked there, and remote threads are never touched.
 */
export function forgetOutcome({ machine, pin, unpaired, cache }: ForgetSteps): RecoveryOutcome {
  const kept = [
    `${machine}'s grant for this phone, until you revoke it there`,
    `Threads on ${machine}`,
  ];
  if (!unpaired) {
    return {
      tone: "bad",
      title: `Couldn't forget ${machine}`,
      erased: [],
      kept: [`This phone's pairing with ${machine}`, ...kept],
      next: ["Try again in a moment."],
      problems: failed("forget", pin),
    };
  }
  const cacheGone = cache?.ok === true;
  return {
    tone: cacheGone ? "ok" : "warn",
    title: `Forgot ${machine}`,
    erased: [
      `This phone's pairing with ${machine}`,
      ...(cacheGone ? [`Cached threads and drafts from ${machine} on this phone`] : []),
    ],
    kept,
    next: [
      `To end this phone's access, revoke it on ${machine}: Noli → Settings → Connection, or noli-server mesh revoke <controller id>.`,
      ...(cacheGone ? [] : ["Clear what's left in Settings → Storage & cache."]),
    ],
    // A failure the core reported although the pin is gone stays visible.
    problems: [
      ...(code(pin) === "not_paired" ? [] : failed("forget", pin)),
      ...(cache === null ? [] : failed("forget", cache)),
    ],
  };
}

export interface ResetSteps {
  /** The runtime's reset (log out and reset). */
  readonly reset: StepResult;
  /**
   * Whether the identity was replaced, read back from the node's status after
   * the call: the core commits the reset before its last steps (key deletion,
   * state removal, syncs), so a failure can follow a reset that happened.
   */
  readonly committed: boolean;
  /** Every cached thread and draft; null when the reset changed nothing. */
  readonly cache: StepResult | null;
  /** What the committed cache clear left over, if it reported anything. */
  readonly leftovers?: CacheLeftovers | null;
}

/**
 * Reset replaces this phone's identity. Tailscale is asked to log the device
 * out, best effort: it can fail on its own and the core does not confirm it,
 * so the outcome never claims the device left the tailnet.
 */
export function resetOutcome({
  reset,
  committed,
  cache,
  leftovers = null,
}: ResetSteps): RecoveryOutcome {
  const kept = [
    "Each machine's grant for this phone's old identity, until you revoke it there",
    "Threads on your machines",
  ];
  if (!committed) {
    return {
      tone: "bad",
      title: "Nothing was reset",
      erased: [],
      kept: ["This phone's identity, sign-in and pairings", ...kept],
      next: [code(reset) === "key_locked" ? "Unlock the phone and reset again." : "Try again."],
      problems: failed("reset", reset),
    };
  }
  const cacheGone = cache?.ok === true;
  return {
    tone: reset.ok && cacheGone ? "ok" : "warn",
    title: reset.ok
      ? "Noli Mesh was reset"
      : code(reset) === "reset_incomplete"
        ? "Noli Mesh was reset, with a key left to delete"
        : "Noli Mesh was reset, but it reported a problem",
    erased: [
      "This phone's Noli Mesh identity and keys",
      "Every pairing",
      "This phone's Tailscale sign-in",
      ...(cacheGone ? ["Cached threads and drafts on this phone"] : []),
    ],
    kept,
    next: [
      "Revoke this phone on each machine: Noli → Settings → Connection, or noli-server mesh revoke <controller id>.",
      "Tailscale was asked to log this device out, but that isn't confirmed. If it's still listed in the Tailscale admin console, remove it there.",
      ...(code(reset) === "reset_incomplete"
        ? ["Unlock the phone and reset again to delete the old key, or relaunch Noli."]
        : []),
      ...(cacheGone ? [] : ["Clear what's left in Settings → Storage & cache."]),
      ...(leftovers !== null && leftovers.filesLeft > 0
        ? [
            `${leftovers.filesLeft} cached ${leftovers.filesLeft === 1 ? "file" : "files"} couldn't be deleted yet; Noli deletes ${leftovers.filesLeft === 1 ? "it" : "them"} at its next start.`,
          ]
        : []),
    ],
    problems: [
      ...failed("reset", reset),
      ...(cache === null ? [] : failed("reset", cache)),
      ...(leftovers?.refreshError ? [describeProblem("reset", leftovers.refreshError)] : []),
    ],
  };
}
