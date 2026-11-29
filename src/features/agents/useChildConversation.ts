import type { AgentOutput, SubagentInfo, UiCommand } from "@melonsmasher/noli-contracts";
import type {
  ConversationContext,
  ConversationItem,
} from "@melonsmasher/noli-presentation/timeline";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useAppData, useThreadEvents, type MutationOutcome } from "../../data";
import {
  childContext,
  childItems,
  hasEarlierPages,
  PAGE_LINES,
  readPages,
  submissionFor,
  type ChildSubmission,
} from "./child-history";

/** A child's saved transcript (`data.snapshots`, ≤ 256 KiB per value). */
export interface SavedChild {
  readonly bindingId: string | null;
  readonly pages: readonly AgentOutput[];
  readonly submissions: readonly ChildSubmission[];
  readonly returnedReport: string | null;
}

export const childKey = (threadId: string, agentId: string) => `agent:${threadId}:${agentId}`;

/** Under the snapshot store's 256 KiB value limit, with room for the envelope. */
export const SAVED_CHILD_BYTES = 200 * 1024;

/** Several `child_history_changed` events in a burst become one read (desktop: 1 s). */
export const HISTORY_COALESCE_MS = 1000;

const encoder = new TextEncoder();
/** The value's size as the snapshot store measures it: its JSON in UTF-8. */
const savedBytes = (value: SavedChild) => encoder.encode(JSON.stringify(value)).length;

/** Whether `page` holds the user span the bridge recorded for `sent` (the "You" match). */
function recordedIn(page: AgentOutput, sent: ChildSubmission): boolean {
  return page.spans.some(
    (span) =>
      span.role === "user" &&
      span.created_ms > sent.afterCreatedMs &&
      !sent.existingUserIds.includes(span.id) &&
      page.text.slice(span.start, span.end) === sent.text,
  );
}

/**
 * The whole value within SAVED_CHILD_BYTES of UTF-8: the oldest pages go
 * first, each with the sends attributed to it, then the oldest remaining
 * sends, then the returned report.
 */
export function fitSaved(value: SavedChild): SavedChild {
  if (savedBytes(value) <= SAVED_CHILD_BYTES) return value;
  let { pages, submissions, returnedReport } = value;
  const fitted = (): SavedChild => ({ ...value, pages, submissions, returnedReport });
  while (pages.length && savedBytes(fitted()) > SAVED_CHILD_BYTES) {
    const [oldest] = pages;
    pages = pages.slice(1);
    submissions = submissions.filter((sent) => !recordedIn(oldest!, sent));
  }
  while (submissions.length && savedBytes(fitted()) > SAVED_CHILD_BYTES)
    submissions = submissions.slice(1);
  if (savedBytes(fitted()) > SAVED_CHILD_BYTES) returnedReport = null;
  return fitted();
}

export interface ChildConversation {
  readonly items: readonly ConversationItem[];
  /** Who the child is and who it talks to; null while it isn't on the roster. */
  readonly context: ConversationContext | null;
  readonly pages: readonly AgentOutput[];
  readonly loading: boolean;
  readonly error: string | null;
  /** The transcript shown is the saved copy, from this time. */
  readonly savedMs: number | null;
  readonly hasEarlier: boolean;
  readonly loadingEarlier: boolean;
  loadEarlier(): Promise<void>;
  /**
   * Runs a child delivery and, once the bridge admitted it, keeps it as the
   * phone's own submission ("You →") and reads the transcript again.
   */
  deliver(
    command: UiCommand,
    run: (command: UiCommand) => Promise<MutationOutcome>,
  ): Promise<MutationOutcome>;
}

/** One child's history in one session; any other identity starts empty. */
interface History {
  readonly identity: string;
  /** The saved-copy lookup for this identity has finished (saving waits for it). */
  readonly hydrated: boolean;
  readonly pages: readonly AgentOutput[];
  readonly savedMs: number | null;
  readonly submissions: readonly ChildSubmission[];
  readonly returnedReport: string | null;
  readonly count: number;
  readonly loadingEarlier: boolean;
  readonly error: string | null;
  /** The read key whose read last settled. */
  readonly settledKey: string | null;
}

function emptyHistory(identity: string): History {
  return {
    identity,
    hydrated: false,
    pages: [],
    savedMs: null,
    submissions: [],
    returnedReport: null,
    count: 1,
    loadingEarlier: false,
    error: null,
    settledKey: null,
  };
}

interface Options {
  readonly visible: boolean;
  readonly online: boolean;
  /** The thread's current conversation binding; the history and its saved copy belong to it. */
  readonly bindingId: string | null;
  readonly agent: SubagentInfo | null;
  readonly all: readonly SubagentInfo[];
}

/**
 * One child's conversation (desktop `subagents.svelte.ts` reads): the
 * newest `agents.output` page on open, older pages on request, a fresh read
 * when the server says the child's committed history changed — never one
 * poll per child — and the saved copy when offline. Reading never starts a
 * turn or revives a parked child.
 */
export function useChildConversation(
  machineId: string,
  threadId: string,
  agentId: string,
  { visible, online, bindingId, agent, all }: Options,
): ChildConversation {
  const data = useAppData();
  // History belongs to one child of one session: a new binding is another history.
  const identity = JSON.stringify([machineId, threadId, agentId, bindingId]);
  const fresh = useMemo(() => emptyHistory(identity), [identity]);
  const [stored, setHistory] = useState<History>(fresh);
  if (stored.identity !== identity) setHistory(fresh);
  const history = stored.identity === identity ? stored : fresh;
  const { pages, savedMs, submissions, returnedReport, count } = history;
  /** Applies `change` only while the history is still `owner`'s: late answers for another identity are dropped. */
  const update = useCallback(
    (owner: string, change: (current: History) => Partial<History>) =>
      setHistory((current) =>
        current.identity === owner ? { ...current, ...change(current) } : current,
      ),
    [],
  );
  const [revision, setRevision] = useState(0);

  // The saved copy first, so an offline open shows what was last read, if it
  // was read under this binding; an unknown binding shows nothing saved.
  useEffect(() => {
    if (bindingId === null) return;
    let cancelled = false;
    void data.snapshots.get<SavedChild>(machineId, childKey(threadId, agentId)).then((saved) => {
      if (cancelled) return;
      update(identity, (current) => {
        if (!saved || saved.value.bindingId !== bindingId) return { hydrated: true };
        // A live read that finished first keeps its pages; the saved sends and
        // report still belong to this history, under any sent since.
        const known = new Set(saved.value.submissions.map((sent) => sent.id));
        return {
          hydrated: true,
          ...(current.pages.length ? {} : { pages: saved.value.pages, savedMs: saved.savedMs }),
          submissions: [
            ...saved.value.submissions,
            ...current.submissions.filter((sent) => !known.has(sent.id)),
          ],
          returnedReport: current.returnedReport ?? saved.value.returnedReport,
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [agentId, bindingId, data, identity, machineId, threadId, update]);

  // A history change for this child, under the binding the thread had when
  // the event arrived, schedules one coalesced read.
  const timer = useRef<{ handle: ReturnType<typeof setTimeout>; bindingId: string | null } | null>(
    null,
  );
  useThreadEvents(machineId, threadId, (event, context) => {
    if (event.event !== "child_history_changed" || event.agent_id !== agentId) return;
    if (event.binding_id !== context.bindingId) return;
    if (timer.current !== null) return;
    timer.current = {
      bindingId: context.bindingId,
      handle: setTimeout(() => {
        timer.current = null;
        setRevision((value) => value + 1);
      }, HISTORY_COALESCE_MS),
    };
  });
  // A refresh scheduled for another session's history is not this one's.
  useEffect(() => {
    if (timer.current !== null && timer.current.bindingId !== bindingId) {
      clearTimeout(timer.current.handle);
      timer.current = null;
    }
  }, [bindingId]);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current.handle);
    },
    [],
  );

  const readable = visible && online;
  // Loading until the read for this history, page count and revision has settled.
  const readKey = `${identity}\n${count}\n${revision}`;
  const loading = readable && history.settledKey !== readKey;
  useEffect(() => {
    if (!readable) return;
    let current = true;
    void readPages(
      agentId,
      count,
      async (offset) => {
        const result = await data.call(machineId, {
          command: {
            command: "agents.output",
            thread_id: threadId,
            agent_id: agentId,
            limit: PAGE_LINES,
            ...(offset === null ? {} : { offset }),
          },
          expected: null,
        });
        if (result.command !== "agents.output")
          throw new Error("The machine answered with something other than the child's history.");
        return result.result;
      },
      () => current,
    )
      .then((read) => {
        if (read) update(identity, () => ({ pages: read, savedMs: null, error: null }));
      })
      .catch((failure: unknown) => {
        if (current)
          update(identity, () => ({
            error: failure instanceof Error ? failure.message : String(failure),
          }));
      })
      .finally(() => {
        if (current) update(identity, () => ({ settledKey: readKey, loadingEarlier: false }));
      });
    return () => {
      current = false;
    };
  }, [agentId, count, data, identity, machineId, readable, readKey, threadId, update]);

  // Save what was read (and the phone's own sends) for offline reading, under its binding.
  const snapshot = useMemo<SavedChild | null>(
    () =>
      bindingId !== null && history.hydrated && savedMs === null && pages.length
        ? fitSaved({ bindingId, pages, submissions, returnedReport })
        : null,
    [bindingId, history.hydrated, pages, returnedReport, savedMs, submissions],
  );
  const savedKey = useRef<string | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const key = `${identity}\n${JSON.stringify(snapshot)}`;
    if (savedKey.current === key) return;
    savedKey.current = key;
    void data.snapshots.put(machineId, childKey(threadId, agentId), snapshot);
  }, [agentId, data, identity, machineId, snapshot, threadId]);

  const loadEarlier = useCallback(async () => {
    if (!readable || !hasEarlierPages(pages)) return;
    update(identity, (current) => ({
      loadingEarlier: true,
      count: Math.max(current.count, current.pages.length) + 1,
    }));
  }, [identity, pages, readable, update]);

  const pagesRef = useRef(pages);
  useLayoutEffect(() => {
    pagesRef.current = pages;
  }, [pages]);
  const deliver = useCallback(
    async (command: UiCommand, run: (command: UiCommand) => Promise<MutationOutcome>) => {
      const delivery =
        command.command === "agents.steer"
          ? "steer"
          : command.command === "agents.follow_up"
            ? "follow_up"
            : command.command === "agents.turn"
              ? "turn"
              : null;
      const before = pagesRef.current;
      const outcome = await run(command);
      if (delivery && outcome.state === "succeeded" && "text" in command) {
        const sent = submissionFor(
          `you:${outcome.commandId}`,
          command.text,
          delivery,
          before,
          Date.now(),
        );
        const result = outcome.result;
        const report =
          result?.command === "agents.turn" && result.result.output && !result.result.aborted
            ? result.result.output
            : null;
        // Recorded in the history it was sent to; a session replaced meanwhile drops it.
        update(identity, (current) => ({
          submissions: [...current.submissions, sent],
          ...(report ? { returnedReport: report } : {}),
        }));
        setRevision((value) => value + 1);
      }
      return outcome;
    },
    [identity, update],
  );

  const context = useMemo(
    () => (agent ? childContext(agent, all, submissions) : null),
    [agent, all, submissions],
  );
  const items = useMemo(
    () => (agent && context ? childItems(pages, agent, context, submissions, returnedReport) : []),
    [agent, context, pages, submissions, returnedReport],
  );

  return {
    items,
    context,
    pages,
    loading,
    error: history.error,
    savedMs,
    hasEarlier: readable && hasEarlierPages(pages),
    loadingEarlier: history.loadingEarlier,
    loadEarlier,
    deliver,
  };
}
