import type { ShellItem, ThreadItem } from "@melonsmasher/noli-contracts";

import {
  applyShellItems,
  applyThreadItems,
  EMPTY_SHELL,
  type ShellView,
  type ThreadView,
} from "../read-models";
import { itemPosition, shellJournal, threadJournal } from "./fixtures";

/** What `crash-child.ts` replays and `crash.test.ts` checks. */
export const CRASH_THREAD = "thread-main";
export const CRASH_SERVER = {
  appIdentity: "phone",
  instanceId: "mac",
  serverId: "server",
  label: "Mac",
};
export const THREAD_STEPS = 400;
export const SHELL_STEPS = 250;

export function crashJournals(seed: number): { thread: ThreadItem[]; shell: ShellItem[] } {
  return {
    thread: threadJournal(seed, CRASH_THREAD, THREAD_STEPS),
    shell: shellJournal(seed, SHELL_STEPS),
  };
}

/** The journal prefix ending with the item at `position`. */
function prefixAt<T extends ThreadItem | ShellItem>(journal: readonly T[], position: string): T[] {
  const index = journal.findIndex((item) => String(itemPosition(item)) === position);
  if (index < 0) throw new Error(`No journal item has position ${position}.`);
  return journal.slice(0, index + 1);
}

/** The thread read model a server stream leaves at `position`. */
export function threadAt(journal: readonly ThreadItem[], position: string): ThreadView {
  const state = applyThreadItems(null, prefixAt(journal, position));
  if (state === null || "deleted" in state)
    throw new Error("The generated thread is never deleted.");
  return state;
}

export function shellAt(journal: readonly ShellItem[], position: string): ShellView {
  return applyShellItems(EMPTY_SHELL, prefixAt(journal, position)).view;
}
