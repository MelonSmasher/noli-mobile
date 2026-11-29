import type { StreamDraft } from "@melonsmasher/noli-presentation/timeline";
import { useEffect, useRef, useState } from "react";

/**
 * How often a streaming answer's growing text reaches the feed. A delta can
 * arrive every frame; each one changes the draft row's text and height, which
 * re-lays out the row and moves the list's end on the UI thread. Twenty times
 * a second reads as continuous typing while leaving the UI thread most frames
 * free (profiled on the iOS simulator).
 */
export const DRAFT_COMMIT_MS = 50;

const sameMessages = (a: readonly StreamDraft[], b: readonly StreamDraft[]) =>
  a.length === b.length && a.every((draft, index) => draft.messageId === b[index]!.messageId);

/**
 * `drafts` as the feed shows them: text growing within the same messages is
 * passed on at most every `interval` ms (the latest text, never a dropped
 * one); a draft that starts, ends or goes away is shown at once.
 */
export function useThrottledDrafts(
  drafts: readonly StreamDraft[],
  interval = DRAFT_COMMIT_MS,
): readonly StreamDraft[] {
  const [shown, setShown] = useState(drafts);
  const latest = useRef(drafts);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const growing = drafts.some((draft) => !draft.ended) && sameMessages(drafts, shown);
  // Adjusting state while rendering: anything but growing text is shown in this render.
  if (shown !== drafts && !growing) setShown(drafts);
  useEffect(() => {
    latest.current = drafts;
    if (shown === drafts || !growing || timer.current !== undefined) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setShown(latest.current);
    }, interval);
  }, [drafts, shown, growing, interval]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return growing ? shown : drafts;
}
