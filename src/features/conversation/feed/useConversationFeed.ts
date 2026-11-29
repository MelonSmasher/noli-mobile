import {
  liveActivity,
  type TimelineRow,
  type TurnPresentation,
} from "@melonsmasher/noli-presentation/timeline";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";

import {
  ConversationProjector,
  feedEntries,
  HISTORY_FRAME_MS,
  SYNC_HISTORY_ITEMS,
  type ConversationInput,
  type FeedEntry,
} from "./projector";

export interface ConversationFeed {
  /** One row per work log (`mergeWorkLogs`): what find, rendering and the live summary read. */
  readonly rows: readonly TimelineRow[];
  readonly entries: readonly FeedEntry[];
  readonly turns: TurnPresentation;
  /** History is being derived across frames and nothing is installed yet. */
  readonly preparing: boolean;
  readonly unfolded: ReadonlySet<string>;
  readonly toggleFold: (foldId: string) => void;
  readonly unfold: (foldIds: readonly string[]) => void;
}

/**
 * The feed's rows for `input`. Short histories derive during render; long
 * ones (≥ SYNC_HISTORY_ITEMS) advance at most HISTORY_FRAME_MS per frame,
 * keeping the previous history on screen until the new one is complete. Live
 * tools and drafts only re-apply onto the installed plan. While the agent
 * runs, the active turn's live summary (`liveActivity`, spec 3.6) places its
 * Working-for header, live row and Thinking row among the entries.
 */
export function useConversationFeed(input: ConversationInput): ConversationFeed {
  const [projector, setProjector] = useState(() => ({
    key: input.key,
    value: new ConversationProjector(),
  }));
  const [unfolded, setUnfolded] = useState(() => ({
    key: input.key,
    value: new Set<string>() as ReadonlySet<string>,
  }));
  // Re-renders when a plan derived across frames lands on the projector.
  const [, bump] = useReducer((count: number) => count + 1, 0);
  let current = projector;
  if (current.key !== input.key) {
    // A different conversation starts over; nothing from the previous one is shown.
    current = { key: input.key, value: new ConversationProjector() };
    setProjector(current);
  }
  const folds = useMemo(
    () => (unfolded.key === input.key ? unfolded.value : new Set<string>()),
    [unfolded, input.key],
  );
  const value = current.value;
  const sync = input.items.length < SYNC_HISTORY_ITEMS;
  // Pure caching on the projector: the same input always installs the same plan.
  if (sync) value.advance(input, Number.POSITIVE_INFINITY);
  const pending = !value.current(input);

  useEffect(() => {
    if (sync || !pending) return;
    let frame = 0;
    const step = () => {
      if (value.advance(input, HISTORY_FRAME_MS, () => performance.now())) bump();
      if (!value.current(input)) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value, input, sync, pending]);

  // The projector caches rows per plan and live inputs.
  const rows = value.rows(input);
  const turns = value.turns;
  const running = !!input.running;
  const compacting = !!input.compacting;
  const live = useMemo(
    () => (running ? liveActivity(rows, { running, startedMs: null, compacting }) : null),
    [rows, running, compacting],
  );
  const entries = useMemo(() => feedEntries(rows, turns, folds, live), [rows, turns, folds, live]);
  // Stable per conversation: rows and the list take these as props, and a
  // streaming delta must not hand them new ones.
  const key = input.key;
  const toggleFold = useCallback(
    (foldId: string) =>
      setUnfolded((previous) => {
        const next = new Set(previous.key === key ? previous.value : []);
        if (next.has(foldId)) next.delete(foldId);
        else next.add(foldId);
        return { key, value: next };
      }),
    [key],
  );
  const unfold = useCallback(
    (foldIds: readonly string[]) =>
      setUnfolded((previous) => {
        const base = previous.key === key ? previous.value : new Set<string>();
        if (foldIds.every((id) => base.has(id))) return previous;
        return { key, value: new Set([...base, ...foldIds]) };
      }),
    [key],
  );
  return {
    rows,
    entries,
    turns,
    preparing: !value.ready,
    unfolded: folds,
    toggleFold,
    unfold,
  };
}
