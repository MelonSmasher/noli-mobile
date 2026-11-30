import type { ClearCacheReport } from "../../data";

/**
 * What Privacy's actions did, in words: what was erased on
 * this phone, what was not touched (remote threads never are), what failed,
 * and what is left to do elsewhere. Forget and reset outcomes belong to
 * Settings → Machines & Noli Mesh.
 */

export interface PrivacyOutcome {
  readonly title: string;
  /** `partial`: the main step happened, a later one did not. */
  readonly tone: "done" | "partial" | "failed";
  readonly erased: readonly string[];
  readonly untouched: readonly string[];
  readonly failed: readonly string[];
  readonly next: readonly string[];
}

/**
 * `AppData.clearCache`'s result: it rejects only when the clearing
 * transaction did not commit, and once committed it resolves with what did
 * not finish afterwards.
 */
export type ClearCacheResult =
  | { readonly ok: true; readonly report: ClearCacheReport }
  | { readonly ok: false; readonly error: unknown };

const REMOTE_THREADS = "Threads, history and settings on your machines";

function isLocked(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "state" in error && error.state === "locked"
  );
}

/** Clearing the local cache (the data layer's `clearCache`). */
export function clearCacheOutcome(input: {
  readonly result: ClearCacheResult;
  readonly drafts: "keep" | "delete";
}): PrivacyOutcome {
  const kept = input.drafts === "keep" ? ["Unsent drafts on this phone"] : [];
  if (!input.result.ok) {
    return {
      title: "The cache was not cleared",
      tone: "failed",
      erased: [],
      untouched: [REMOTE_THREADS, "Everything cached on this phone"],
      failed: [
        isLocked(input.result.error)
          ? "The cache is locked until this phone is unlocked."
          : "Clearing did not start, so nothing was removed.",
      ],
      next: ["Try again."],
    };
  }
  const { filesLeft, refreshError } = input.result.report;
  const failed: string[] = [];
  const next: string[] = [];
  if (filesLeft > 0) {
    failed.push(
      `${filesLeft === 1 ? "1 attachment file" : `${filesLeft} attachment files`} could not be deleted yet. Noli no longer uses ${filesLeft === 1 ? "it" : "them"} and deletes ${filesLeft === 1 ? "it" : "them"} the next time it starts.`,
    );
    next.push("Restart Noli to finish deleting the files.");
  }
  if (refreshError) {
    failed.push("Open threads did not reload after clearing; they may still show cached content.");
    if (filesLeft === 0) next.push("Restart Noli to reload.");
  }
  return {
    title:
      failed.length === 0 ? "Cleared the cache on this phone" : "Cleared the cache, with problems",
    tone: failed.length === 0 ? "done" : "partial",
    erased: [
      input.drafts === "delete"
        ? "Cached threads and drafts, and their records of attachment files"
        : "Cached threads and their records of attachment files",
      ...(filesLeft === 0 ? ["The attachment files themselves"] : []),
    ],
    untouched: [REMOTE_THREADS, "Paired machines and this phone's identity", ...kept],
    failed,
    next,
  };
}

/** What a lost or stolen phone needs, and what cannot be done from elsewhere. */
export const LOST_PHONE = {
  steps: [
    "On each paired machine, revoke the phone in Noli under Settings → Mesh → Devices that control this one, or run `noli-server mesh revoke <controller-id>`.",
    "Remove the phone from your tailnet in the Tailscale admin console (login.tailscale.com/admin/machines).",
  ],
  caveat:
    "Noli cannot erase a phone remotely, and never reports that it did. The phone's cache stays encrypted under a key that never leaves it; revoking stops the phone from reaching your machines.",
} as const;
