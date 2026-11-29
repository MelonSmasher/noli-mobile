import type {
  LiveState,
  MessageQueue,
  Project,
  ShellItem,
  ThreadItem,
  ThreadSummary,
  TimelineBody,
  TimelineItem,
} from "@melonsmasher/noli-contracts";

/*
 * Test payloads built with the contract types of @melonsmasher/noli-contracts
 * (the compiler checks every field) and validated at run time against the
 * package's `noli-client.schema.json` (`schema.ts`). Nothing here ships in the
 * app.
 */

export function project(id: string, revision = 1, overrides: Partial<Project> = {}): Project {
  return {
    id,
    name: `project-${id}`,
    path: `/Users/dev/src/${id}`,
    is_git: true,
    default_branch: "main",
    revision,
    ...overrides,
  };
}

export function threadSummary(
  id: string,
  revision: number,
  overrides: Partial<ThreadSummary> = {},
): ThreadSummary {
  return {
    id,
    title: `Thread ${id}`,
    activity: "idle",
    changes: [],
    created_ms: 1_760_000_000_000,
    last_activity_ms: 1_760_000_000_000 + revision,
    needs_attention: false,
    revision,
    settings: { approval: "agent_default", model: "claude-opus-5-5" },
    settlement: { auto_settle_disabled: false, kept_active: false, settled: false },
    state: "active",
    unread: false,
    binding_id: "binding-1",
    project_id: "p1",
    workspace: { kind: "worktree", path: `/Users/dev/.noli/worktrees/${id}`, branch: `noli/${id}` },
    ...overrides,
  };
}

export function timelineItem(
  id: string,
  body: TimelineBody,
  overrides: Partial<TimelineItem> = {},
): TimelineItem {
  return {
    id,
    binding_id: "binding-1",
    body,
    created_ms: 1_760_000_000_000,
    on_path: true,
    entry_id: `entry-${id}`,
    turn_id: "turn-1",
    ...overrides,
  };
}

export function assistant(text: string): TimelineBody {
  return { kind: "assistant", aborted: false, blocks: [{ type: "text", text }], model: null };
}

export function toolResult(callId: string, text: string): TimelineBody {
  return { kind: "tool_result", call_id: callId, tool: "bash", is_error: false, text };
}

export function prompt(
  text: string,
  delivery: "prompt" | "steer" | "follow_up" = "prompt",
): TimelineBody {
  return { kind: "prompt", delivery, state: "sent", text };
}

export function messageQueue(texts: readonly string[], revision = 1): MessageQueue {
  return {
    revision,
    items: texts.map((text, index) => ({
      id: `queued-${index}`,
      text,
      created_ms: 1_760_000_000_000 + index,
      updated_ms: 1_760_000_000_000 + index,
    })),
  };
}

export const IDLE_LIVE: LiveState = {
  capabilities: ["steer", "follow_up", "interrupt"],
  process: "live",
  queue: { steering: [], follow_up: [] },
  running_tools: [],
  statuses: [],
  subagents: [],
  widgets: [],
};

export function snapshot(
  thread: ThreadSummary,
  items: TimelineItem[],
  position: number,
  options: { before?: string | null; queued?: MessageQueue } = {},
): ThreadItem {
  return {
    type: "snapshot",
    reason: "initial",
    snapshot: {
      thread,
      items,
      before: options.before ?? null,
      live: IDLE_LIVE,
      position,
      ...(options.queued ? { queued: options.queued } : {}),
    },
  };
}

/** Deterministic pseudo-random numbers (mulberry32), so generated journals are reproducible. */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A thread stream as a server journal would deliver it: a snapshot, then
 * new items, items sent again with new content, steers that become history
 * entries (and move), items leaving the path, summary and queue changes,
 * ephemeral live items and `synced` markers. Positions grow with gaps.
 */
export function threadJournal(seed: number, threadId: string, steps: number): ThreadItem[] {
  const next = random(seed);
  let position = 1000;
  const advance = () => (position += 1 + Math.floor(next() * 3));
  let revision = 1;
  let summary = threadSummary(threadId, revision);
  const items: TimelineItem[] = [];
  for (let index = 0; index < 20; index++) {
    items.push(timelineItem(`i${index}`, assistant(`Earlier reply ${index} `.repeat(4))));
  }
  const journal: ThreadItem[] = [snapshot(summary, items, advance(), { before: "page-0" })];
  let counter = 20;
  const known: TimelineItem[] = [...items];
  for (let step = 0; step < steps; step++) {
    const roll = next();
    if (roll < 0.35) {
      const item = timelineItem(`i${counter++}`, assistant(`Reply ${step}: ${"text ".repeat(20)}`));
      known.push(item);
      journal.push({ type: "timeline", item, position: advance() });
    } else if (roll < 0.5 && known.length > 0) {
      const at = Math.floor(next() * known.length);
      const updated = { ...known[at]!, body: toolResult(`call-${step}`, `output of step ${step}`) };
      known[at] = updated;
      journal.push({ type: "timeline", item: updated, position: advance() });
    } else if (roll < 0.58) {
      const id = `s${counter++}`;
      const pending = timelineItem(id, prompt(`Steer ${step}`, "steer"), { entry_id: null });
      journal.push({ type: "timeline", item: pending, position: advance() });
      const consumed = { ...pending, entry_id: `entry-${id}` };
      known.push(consumed);
      journal.push({ type: "timeline", item: consumed, position: advance() });
    } else if (roll < 0.63 && known.length > 2) {
      const at = Math.floor(next() * known.length);
      const off = { ...known[at]!, on_path: false };
      known.splice(at, 1);
      journal.push({ type: "timeline", item: off, position: advance() });
    } else if (roll < 0.75) {
      revision = advance();
      summary = { ...summary, revision, activity: next() < 0.5 ? "running" : "idle" };
      journal.push({ type: "summary", thread: summary, position: revision });
    } else if (roll < 0.83) {
      const texts = Array.from({ length: Math.floor(next() * 3) }, (_, i) => `Queued ${step}.${i}`);
      journal.push({ type: "queued", queue: messageQueue(texts), position: advance() });
    } else if (roll < 0.92) {
      journal.push({
        type: "live",
        event: {
          event: "stream_delta",
          message_id: `m${step}`,
          block: 0,
          kind: "text",
          text: "par",
        },
      });
    } else {
      journal.push({ type: "synced", position: advance() });
    }
  }
  return journal;
}

/** A shell stream: a snapshot, then project and thread changes, removals and deletions. */
export function shellJournal(seed: number, steps: number): ShellItem[] {
  const next = random(seed);
  let position = 5000;
  const advance = () => (position += 1 + Math.floor(next() * 3));
  const threads = new Map<string, ThreadSummary>();
  for (let index = 0; index < 8; index++) {
    threads.set(`t${index}`, threadSummary(`t${index}`, index + 1));
  }
  const journal: ShellItem[] = [
    {
      type: "snapshot",
      reason: "initial",
      position: advance(),
      projects: [project("p1"), project("p2")],
      threads: [...threads.values()],
    },
  ];
  let counter = 8;
  for (let step = 0; step < steps; step++) {
    const roll = next();
    const ids = [...threads.keys()];
    if (roll < 0.4) {
      const id =
        next() < 0.5 || ids.length === 0 ? `t${counter++}` : ids[Math.floor(next() * ids.length)]!;
      const position = advance();
      const thread = threadSummary(id, position, { title: `Thread ${id} at ${position}` });
      threads.set(id, thread);
      journal.push({ type: "thread", thread, position });
    } else if (roll < 0.5 && ids.length > 0) {
      const id = ids[Math.floor(next() * ids.length)]!;
      threads.delete(id);
      journal.push({ type: "thread_removed", thread_id: id, position: advance() });
    } else if (roll < 0.58 && ids.length > 0) {
      const id = ids[Math.floor(next() * ids.length)]!;
      threads.delete(id);
      journal.push({ type: "thread_deleted", thread_id: id, position: advance() });
    } else if (roll < 0.7) {
      const position = advance();
      journal.push({
        type: "project",
        project: project(`p${1 + Math.floor(next() * 3)}`, position),
        position,
      });
    } else if (roll < 0.75) {
      journal.push({ type: "project_removed", project_id: "p3", position: advance() });
    } else {
      journal.push({ type: "synced", position: advance() });
    }
  }
  return journal;
}

/** The items a resumed stream sends after `position`: everything later in the journal. */
export function replayAfter<T extends ThreadItem | ShellItem>(
  journal: readonly T[],
  position: string | null,
): T[] {
  if (position === null) return [...journal];
  let last = -1;
  journal.forEach((item, index) => {
    const at = itemPosition(item);
    if (at !== null && BigInt(at) <= BigInt(position)) last = index;
  });
  return journal.slice(last + 1);
}

export function itemPosition(item: ThreadItem | ShellItem): number | null {
  if (item.type === "snapshot") return "snapshot" in item ? item.snapshot.position : item.position;
  return "position" in item ? item.position : null;
}
