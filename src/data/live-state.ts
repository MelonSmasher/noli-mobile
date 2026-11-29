import type { LiveEvent, LiveState, TimelineItem } from "@melonsmasher/noli-contracts";
import {
  applySubagentsChanged,
  newLiveOrder,
  observeLiveOrder,
  observeTimelineOrder,
  type LiveOrder,
  type StreamDraft,
} from "@melonsmasher/noli-presentation/timeline";

/*
 * A thread's ephemeral live state, folded the way Noli Desktop folds it
 * (staging `app/src/lib/store.svelte.ts` `#applyLive`, `live_state`,
 * `#upsertItem`'s draft hand-off), but immutably: every change makes new
 * objects for what changed and keeps the rest identical, so React sees the
 * change and memoised rows don't re-render. `order` is the presentation
 * package's LiveOrder, which its functions mutate in place; `revision`
 * counts those mutations.
 *
 * Nothing here is ever persisted.
 */

export type NoticeEvent = Extract<LiveEvent, { event: "notice" }>;

export interface LiveView {
  readonly live: LiveState | null;
  readonly drafts: readonly StreamDraft[];
  readonly order: LiveOrder;
  readonly notices: readonly NoticeEvent[];
  readonly editorText: string | null;
  /** Bumps on `commands_changed`: the thread's command list must be read again. */
  readonly commandsRevision: number;
  /** Bumps whenever `order` is mutated. */
  readonly revision: number;
}

export const EMPTY_LIVE: LiveView = {
  live: null,
  drafts: [],
  order: newLiveOrder(),
  notices: [],
  editorText: null,
  commandsRevision: 0,
  revision: 0,
};

export function emptyLive(): LiveView {
  return { ...EMPTY_LIVE, order: newLiveOrder() };
}

/** A `live_state` item: the server's whole live state; streaming drafts start over. */
export function applyLiveState(view: LiveView, live: LiveState): LiveView {
  return { ...view, live, drafts: [], order: newLiveOrder(), revision: view.revision + 1 };
}

function upsertKeyed<T extends { key: string }>(
  list: readonly T[],
  key: string,
  value: T | null,
): T[] {
  const index = list.findIndex((entry) => entry.key === key);
  if (value === null) return index < 0 ? (list as T[]) : list.filter((_, at) => at !== index);
  if (index < 0) return [...list, value];
  const next = list.slice();
  next[index] = value;
  return next;
}

/** Applies one `live` event. Events about a live state not yet received only touch drafts. */
export function applyLiveEvent(view: LiveView, event: LiveEvent): LiveView {
  observeLiveOrder(view.order, event);
  const ordered = { ...view, revision: view.revision + 1 };
  const live = view.live;
  const withLive = (patch: Partial<LiveState>) =>
    live === null ? ordered : { ...ordered, live: { ...live, ...patch } };
  switch (event.event) {
    case "process": {
      const next = withLive({ process: event.state, process_detail: event.detail ?? null });
      if (event.state === "exited" || event.state === "failed" || event.state === "not_running") {
        return {
          ...next,
          live: next.live && { ...next.live, running_tools: [] },
          drafts: [],
          order: newLiveOrder(),
        };
      }
      return next;
    }
    case "session":
      return withLive({ session: event.session });
    case "capabilities":
      return withLive({ capabilities: event.available });
    case "queue":
      return withLive({ queue: event.queue });
    case "stream_started":
      return {
        ...ordered,
        drafts: [
          ...view.drafts.filter((draft) => draft.messageId !== event.message_id),
          { messageId: event.message_id, role: event.role, blocks: [], ended: false },
        ],
      };
    case "stream_delta": {
      const index = view.drafts.findIndex((draft) => draft.messageId === event.message_id);
      const draft: StreamDraft =
        index >= 0
          ? view.drafts[index]!
          : { messageId: event.message_id, role: "assistant", blocks: [], ended: false };
      const blocks = draft.blocks.slice();
      const block = blocks[event.block];
      blocks[event.block] = block
        ? { kind: block.kind, text: block.text + event.text }
        : { kind: event.kind, text: event.text };
      const drafts = view.drafts.slice();
      if (index >= 0) drafts[index] = { ...draft, blocks };
      else drafts.push({ ...draft, blocks });
      return { ...ordered, drafts };
    }
    case "stream_ended": {
      const draft = view.drafts.find((candidate) => candidate.messageId === event.message_id);
      if (!draft) return ordered;
      // Nothing worth keeping (a tool-only message): drop it now.
      const keep = draft.blocks.some(
        (block) => block && block.kind !== "tool_arguments" && block.text.length > 0,
      );
      return {
        ...ordered,
        drafts: keep
          ? view.drafts.map((candidate) =>
              candidate === draft ? { ...draft, ended: true } : candidate,
            )
          : view.drafts.filter((candidate) => candidate !== draft),
      };
    }
    case "tool_started": {
      if (live === null) return ordered;
      const index = live.running_tools.findIndex((tool) => tool.call_id === event.tool.call_id);
      const tools = live.running_tools.slice();
      if (index >= 0) tools[index] = event.tool;
      else tools.push(event.tool);
      return withLive({ running_tools: tools });
    }
    case "tool_output": {
      if (live === null) return ordered;
      const index = live.running_tools.findIndex((tool) => tool.call_id === event.call_id);
      if (index < 0) return ordered;
      const tools = live.running_tools.slice();
      tools[index] = { ...tools[index]!, output: event.output };
      return withLive({ running_tools: tools });
    }
    case "tool_ended":
      if (live === null) return ordered;
      return withLive({
        running_tools: live.running_tools.filter((tool) => tool.call_id !== event.call_id),
      });
    case "status":
      if (live === null) return ordered;
      return withLive({
        statuses: upsertKeyed(
          live.statuses,
          event.key,
          event.text == null || event.text === "" ? null : { key: event.key, text: event.text },
        ),
      });
    case "widget":
      if (live === null) return ordered;
      return withLive({
        widgets: upsertKeyed(
          live.widgets,
          event.key,
          !event.lines || event.lines.length === 0 ? null : { key: event.key, lines: event.lines },
        ),
      });
    case "subagents":
      return withLive({ subagents: event.agents });
    case "subagents_changed": {
      // `roster.deltas@1`: only the rows that changed, merged as the server
      // merges them (noli-ui-api `LiveState::apply_subagents_changed`).
      if (live === null) return ordered;
      const removed = event.removed ?? [];
      const controls = live.agent_controls;
      return withLive({
        subagents: applySubagentsChanged(live.subagents, event.agents, removed),
        ...(controls && {
          agent_controls: {
            ...controls,
            agents: applySubagentsChanged(controls.agents, event.agents, removed),
          },
        }),
      });
    }
    case "agent_controls":
      return withLive({ agent_controls: event.controls, subagents: event.controls.agents });
    case "work":
      return withLive({
        work: event.work ?? null,
        progress_ms: event.progress_ms ?? null,
        progress_observed_ms: event.progress_observed_ms ?? null,
      });
    case "notice": {
      if (event.source == null) return { ...ordered, notices: [...view.notices, event] };
      const index = view.notices.findIndex((notice) => notice.source === event.source);
      if (event.message === "") {
        return index < 0
          ? ordered
          : { ...ordered, notices: view.notices.filter((_, at) => at !== index) };
      }
      const notices = view.notices.slice();
      if (index >= 0) notices[index] = event;
      else notices.push(event);
      return { ...ordered, notices };
    }
    case "commands_changed":
      return { ...ordered, commandsRevision: view.commandsRevision + 1 };
    case "editor_text":
      return { ...ordered, editorText: event.text };
    default:
      // task_watches, child_history_changed, open_url, compaction, retry and
      // input requests have no state here; screens subscribe to them as events.
      return ordered;
  }
}

/**
 * A durable timeline item arrived: inputs take their first observed place,
 * and the streaming draft it finalises leaves (desktop `#upsertItem`).
 * `known` says whether the transcript already held the item.
 */
export function observeItem(view: LiveView, item: TimelineItem, known: boolean): LiveView {
  if (item.body.kind === "assistant" && known) return view;
  const persisted = observeTimelineOrder(view.order, item, view.drafts as StreamDraft[]);
  return {
    ...view,
    revision: view.revision + 1,
    drafts:
      persisted === undefined
        ? view.drafts
        : view.drafts.filter((draft) => draft.messageId !== persisted),
  };
}
