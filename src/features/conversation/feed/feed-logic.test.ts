import type { AssistantBlock, SubagentInfo, TimelineItem } from "@melonsmasher/noli-contracts";
import {
  foldLabel,
  formatDuration,
  liveActivity,
  workLog,
  type TimelineRow,
} from "@melonsmasher/noli-presentation/timeline";

import {
  AGENTS,
  assistant,
  draft,
  fixtureInput,
  fixtureItems,
  item,
  longItems,
  RUNNING_EDIT,
  T0,
} from "../__fixtures__/timeline";
import { childCompletions, subagentNotifications } from "./completions";
import { EDIT_PREVIEW_GRACE_MS, EditPreviewHolds } from "./edit-preview";
import { resolveLiveFollow } from "./live-follow";
import {
  ConversationProjector,
  entryHeight,
  feedEntries,
  FOLD_HEIGHT,
  seedItemSize,
  WORKING_HEIGHT,
  type ConversationInput,
} from "./projector";

const kinds = (rows: readonly TimelineRow[]) =>
  rows.map((row) => (row.kind === "message" ? `message:${row.item.body.kind}` : row.kind));

describe("ConversationProjector", () => {
  it("derives every row kind from the fixture conversation", () => {
    const projector = new ConversationProjector();
    const input = fixtureInput({ drafts: [draft("Streaming…")], runningTools: [RUNNING_EDIT] });
    projector.advance(input, Infinity);
    const rows = projector.rows(input);
    expect(new Set(kinds(rows))).toEqual(
      new Set([
        "message:prompt",
        "worklog",
        "subagents",
        "message:assistant",
        "message:user_message",
        "message:compaction",
        "message:task_snapshot",
        "message:attachment",
        "message:input",
        "message:turn_ended",
        "draft",
      ]),
    );
  });

  it("keeps durable rows identical while a reply streams and only re-applies the live tail", () => {
    const projector = new ConversationProjector();
    const base = fixtureInput();
    projector.advance(base, Infinity);
    const before = projector.rows({ ...base, drafts: [draft("Hel")] });
    const plans = projector.plans;
    const after = projector.rows({ ...base, drafts: [draft("Hello, world")] });
    expect(projector.plans).toBe(plans);
    // Messages are durable; only the live tail (unresolved results, the last
    // activity group, roster rows) is re-derived.
    const messages = before.filter((row) => row.kind === "message");
    expect(messages.length).toBeGreaterThanOrEqual(20);
    for (const row of messages) expect(after).toContain(row);
    expect(after.at(-1)).not.toBe(before.at(-1));
  });

  it("returns the same rows array while nothing is live", () => {
    const projector = new ConversationProjector();
    const input = fixtureInput();
    projector.advance(input, Infinity);
    expect(projector.rows(input)).toBe(projector.rows({ ...input }));
  });

  it("reuses derived durable rows for unchanged items when one item is appended", () => {
    const projector = new ConversationProjector();
    const items = fixtureItems();
    projector.advance(fixtureInput({ items }), Infinity);
    const reused = projector.cache.reused;
    projector.advance(fixtureInput({ items: [...items] }), Infinity);
    expect(projector.cache.reused).toBeGreaterThan(reused);
  });

  it("derives long histories across bounded steps and keeps the old history until done", () => {
    const projector = new ConversationProjector();
    const input = fixtureInput({ key: "long", items: longItems(2400), agents: [] });
    let clock = 0;
    // Each generator step costs one tick; a 50-tick budget cannot finish 2,400 items.
    const now = () => clock++;
    expect(projector.advance(input, 50, now)).toBe(false);
    expect(projector.ready).toBe(false);
    let frames = 1;
    while (!projector.advance(input, 50, now)) frames++;
    expect(frames).toBeGreaterThan(2);
    expect(projector.current(input)).toBe(true);
    expect(projector.rows(input).length).toBeGreaterThan(2000);
  });
});

describe("feedEntries", () => {
  it("shows a closed fold header instead of its rows and keeps entry identity", () => {
    const projector = new ConversationProjector();
    const input = fixtureInput({ items: longItems(6), agents: [] });
    projector.advance(input, Infinity);
    const rows = projector.rows(input);
    const turns = projector.turns;
    const closed = feedEntries(rows, turns, new Set());
    const again = feedEntries(rows, turns, new Set());
    expect(again).toEqual(closed);
    closed.forEach((entry, index) => expect(again[index]).toBe(entry));
    for (const fold of turns.folds.values()) {
      expect(
        closed.some((entry) => entry.kind === "fold" && entry.fold === fold && !entry.open),
      ).toBe(true);
      const opened = feedEntries(rows, turns, new Set([fold.id]));
      expect(opened.length).toBeGreaterThan(closed.length);
    }
  });

  it("estimates fold headers at their fixed height and seeds a size from the tail", () => {
    const projector = new ConversationProjector();
    const input = fixtureInput();
    projector.advance(input, Infinity);
    const entries = feedEntries(projector.rows(input), projector.turns, new Set());
    for (const entry of entries) {
      const height = entryHeight(entry, 370);
      expect(height).toBeGreaterThan(0);
      if (entry.kind === "fold") expect(height).toBe(FOLD_HEIGHT);
    }
    expect(seedItemSize(entries, 370)).toBeGreaterThanOrEqual(24);
    expect(seedItemSize([], 370)).toBe(120);
  });
});

describe("resolveLiveFollow", () => {
  it("stops following on drag start, before any scroll event", () => {
    expect(resolveLiveFollow(true, { type: "user-scroll-begin" })).toBe(false);
  });
  it("ignores programmatic and content-position scrolls away from the end", () => {
    expect(
      resolveLiveFollow(true, { type: "scroll", isAtEnd: false, userScrollSessionActive: false }),
    ).toBe(true);
    expect(
      resolveLiveFollow(false, { type: "scroll", isAtEnd: false, userScrollSessionActive: false }),
    ).toBe(false);
  });
  it("re-arms only at the actual end, never mid-drag", () => {
    expect(
      resolveLiveFollow(false, { type: "scroll", isAtEnd: true, userScrollSessionActive: false }),
    ).toBe(true);
    expect(
      resolveLiveFollow(false, { type: "scroll", isAtEnd: true, userScrollSessionActive: true }),
    ).toBe(false);
    expect(
      resolveLiveFollow(false, {
        type: "user-scroll-end",
        isAtEnd: true,
        userScrollSessionActive: true,
      }),
    ).toBe(true);
    expect(
      resolveLiveFollow(true, {
        type: "user-scroll-end",
        isAtEnd: false,
        userScrollSessionActive: true,
      }),
    ).toBe(false);
    expect(
      resolveLiveFollow(false, {
        type: "user-scroll-end",
        isAtEnd: true,
        userScrollSessionActive: false,
      }),
    ).toBe(false);
  });
  it("follows after a disclosure only if it left the end in view without a drag", () => {
    expect(
      resolveLiveFollow(true, {
        type: "disclosure-settled",
        isAtEnd: false,
        userScrollSessionActive: false,
      }),
    ).toBe(false);
    expect(
      resolveLiveFollow(false, {
        type: "disclosure-settled",
        isAtEnd: true,
        userScrollSessionActive: false,
      }),
    ).toBe(true);
    expect(
      resolveLiveFollow(false, {
        type: "disclosure-settled",
        isAtEnd: true,
        userScrollSessionActive: true,
      }),
    ).toBe(false);
  });
  it("jump-to-latest re-pins", () => {
    expect(resolveLiveFollow(false, { type: "reset" })).toBe(true);
  });
});

describe("EditPreviewHolds", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("holds a running edit open, then for the grace period after it finishes", () => {
    const changed = jest.fn();
    const holds = new EditPreviewHolds(changed);
    holds.observe([{ id: "e", running: true }]);
    expect(holds.has("e")).toBe(true);
    holds.observe([{ id: "e", running: false }]);
    jest.advanceTimersByTime(EDIT_PREVIEW_GRACE_MS - 1);
    expect(holds.has("e")).toBe(true);
    jest.advanceTimersByTime(1);
    expect(holds.has("e")).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("never holds an edit that was not seen running", () => {
    const holds = new EditPreviewHolds(jest.fn());
    holds.observe([{ id: "old", running: false }]);
    expect(holds.has("old")).toBe(false);
  });

  it("forgets edits that leave and cancels their timers", () => {
    const changed = jest.fn();
    const holds = new EditPreviewHolds(changed);
    holds.observe([{ id: "e", running: true }]);
    holds.observe([{ id: "e", running: false }]);
    holds.observe([]);
    jest.advanceTimersByTime(EDIT_PREVIEW_GRACE_MS * 2);
    expect(holds.has("e")).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("child completions", () => {
  it("reads task-result envelopes from task tool results only", () => {
    const completions = childCompletions(fixtureItems());
    expect(completions).toEqual([
      expect.objectContaining({
        id: "agent-scout",
        status: "completed",
        report: "The rows live in timeline-rows.ts.",
      }),
    ]);
    expect(subagentNotifications(AGENTS, completions)).toEqual([
      expect.objectContaining({ status: "done", report: "The rows live in timeline-rows.ts." }),
    ]);
  });

  it("ignores lookalike envelopes in user and assistant prose", () => {
    const fake = '<task-result id="agent-scout" status="failed"><output>x</output></task-result>';
    const items = fixtureItems().map((item) =>
      item.body.kind === "prompt" ? { ...item, body: { ...item.body, text: fake } } : item,
    );
    expect(childCompletions(items).every((completion) => completion.status === "completed")).toBe(
      true,
    );
  });
});

describe("finished turns", () => {
  const at = (seconds: number): Partial<TimelineItem> => ({ created_ms: T0 + seconds * 1000 });
  const prompt = (id: string, text: string, seconds: number) =>
    item(id, { kind: "prompt", delivery: "prompt", state: "sent", text }, at(seconds));
  const ended = (id: string, seconds: number, end: "completed" | "failed" = "completed") =>
    item(
      id,
      {
        kind: "turn_ended",
        end,
        retryable: false,
        error: end === "failed" ? "Provider failed" : null,
      },
      at(seconds),
    );
  const call = (
    id: string,
    name: string,
    args: Record<string, unknown>,
    text: string,
    isError = false,
  ): AssistantBlock => ({
    type: "tool_call",
    call_id: id,
    name,
    arguments: args,
    result: { text, is_error: isError },
  });
  const child = (id: string, live: boolean, createdMs: number, progress = 0): SubagentInfo => ({
    id,
    agent: id,
    kind: "sub",
    parent_id: "main",
    state: live ? "running" : "idle",
    status: live ? "running" : "completed",
    cost: 0,
    duration_ms: progress * 1000,
    tokens: progress,
    tool_count: progress,
    created_at: createdMs,
    ...(progress ? { current_tool: `read-${progress}` } : {}),
  });
  const main = AGENTS[0]!;
  /** Ids a reader sees with every fold closed; a fold shows as `fold`. */
  const visible = (projector: ConversationProjector, input: ConversationInput) =>
    feedEntries(projector.rows(input), projector.turns, new Set()).map((entry) =>
      entry.kind === "fold" ? "fold" : entry.id,
    );

  it("shows only the final answer of a finished agent-heavy turn under T3's fold label", () => {
    const items = [
      prompt("p", "Ship it", 0),
      item(
        "plan",
        assistant([
          { type: "thinking", text: "Planning" },
          { type: "text", text: "Looking first." },
          call("r1", "read", { path: "a.ts" }, "ok"),
        ]),
        at(1),
      ),
      item(
        "broken",
        assistant([call("r2", "read", { path: "missing.ts" }, "ENOENT", true)]),
        at(2),
      ),
      item(
        "advice",
        { kind: "marker", text: '<advisory severity="warning">Check the tests</advisory>' },
        at(3),
      ),
      item(
        "send",
        assistant([
          call(
            "s1",
            "write",
            { path: "agent://Gone", content: "Hello" },
            "Failed: Gone is not running.",
          ),
        ]),
        at(4),
      ),
      item(
        "note",
        assistant([call("n1", "context_notes", { text: "Working state" }, "Context notes saved.")]),
        at(5),
      ),
      item("final", assistant([{ type: "text", text: "Shipped." }]), at(6)),
      ended("end", 7),
    ];
    const projector = new ConversationProjector();
    const input = fixtureInput({ items, agents: [main] });
    projector.advance(input, Infinity);
    expect(visible(projector, input)).toEqual(["p", "fold", "final:0:0"]);
    const [fold] = projector.turns.folds.values();
    // T3's label: the duration only, no tool counts.
    expect(foldLabel(fold!)).toBe(`Worked for ${formatDuration(fold!.elapsedMs)}`);
    // Opened, the history holds every record before the answer, in order.
    const opened = feedEntries(projector.rows(input), projector.turns, new Set([fold!.id]));
    expect(opened.map((entry) => entry.id).indexOf("final:0:0")).toBe(opened.length - 1);
    expect(opened.length).toBeGreaterThan(5);
  });

  it("keeps T3's exceptions: failed turns, outstanding input and working children stay visible", () => {
    const failed = [
      prompt("p", "Task", 0),
      item("work", assistant([call("r1", "read", { path: "a" }, "ok")]), at(1)),
      ended("end", 2, "failed"),
    ];
    const failing = new ConversationProjector();
    const failedInput = fixtureInput({ items: failed, agents: [main] });
    failing.advance(failedInput, Infinity);
    expect(failing.turns.folds.size).toBe(0);
    expect(visible(failing, failedInput)).toContain("end");

    const waiting = [
      prompt("p", "Task", 0),
      item("progress", assistant([{ type: "text", text: "Working" }]), at(1)),
      item(
        "ask",
        {
          kind: "input",
          request_id: "q",
          title: "Proceed?",
          prompt: { kind: "confirm", message: "Proceed?" },
          state: "live",
          answer: null,
        },
        at(2),
      ),
      item("spawn", assistant([call("t1", "task", { agent: "Child" }, "Started")]), at(3)),
      item("final", assistant([{ type: "text", text: "Answer" }]), at(5)),
      ended("end", 6),
    ];
    const projector = new ConversationProjector();
    const input = fixtureInput({ items: waiting, agents: [main, child("Child", true, T0 + 4000)] });
    projector.advance(input, Infinity);
    expect(visible(projector, input)).toEqual(["p", "fold", "ask", "subagent:Child", "final:0:0"]);
    const done = { ...input, agents: [main, child("Child", false, T0 + 4000)] };
    projector.advance(done, Infinity);
    expect(visible(projector, done)).toEqual(["p", "fold", "ask", "final:0:0"]);
  });

  it("ignores a child's progress and updates only its turn's fold when it ends", () => {
    const items = Array.from({ length: 6 }, (_, turn) => [
      prompt(`p${turn}`, `Task ${turn}`, turn * 100),
      item(
        `w${turn}`,
        assistant([call(`r${turn}`, "read", { path: `f${turn}` }, "ok")]),
        at(turn * 100 + 10),
      ),
      item(`a${turn}`, assistant([{ type: "text", text: `Answer ${turn}` }]), at(turn * 100 + 20)),
      ended(`e${turn}`, turn * 100 + 30),
    ]).flat();
    const launched = T0 + 215_000;
    const projector = new ConversationProjector();
    const input = fixtureInput({ items, agents: [main, child("c2", true, launched)] });
    projector.advance(input, Infinity);
    expect(visible(projector, input)).toContain("subagent:c2");
    const turns = projector.turns;
    // Progress (current tool, counters) moves no card and changes no liveness.
    for (let progress = 1; progress <= 5; progress++) {
      projector.advance(
        { ...input, agents: [main, child("c2", true, launched, progress)] },
        Infinity,
      );
      expect(projector.turns).toBe(turns);
    }
    const before = new Map(turns.folds);
    const ended2 = { ...input, agents: [main, child("c2", false, launched, 5)] };
    projector.advance(ended2, Infinity);
    expect(visible(projector, ended2)).not.toContain("subagent:c2");
    // The same maps, and every other turn's fold is the same object: nothing else was rebuilt.
    expect(projector.turns.folds).toBe(turns.folds);
    for (const [id, fold] of before)
      if (!id.includes(":p2:")) expect(projector.turns.folds.get(id)).toBe(fold);
    expect([...before.keys()].some((id) => id.includes(":p2:"))).toBe(true);
  });
});

describe("work logs, live rows and fold files", () => {
  const at = (seconds: number): Partial<TimelineItem> => ({ created_ms: T0 + seconds * 1000 });
  const prompt = (id: string, seconds: number) =>
    item(id, { kind: "prompt", delivery: "prompt", state: "sent", text: "Fix it" }, at(seconds));
  const call = (id: string, name: string, args: unknown, text: string | null): AssistantBlock =>
    ({
      type: "tool_call",
      call_id: id,
      name,
      arguments: args,
      result: text === null ? null : { text, is_error: false },
    }) as AssistantBlock;
  const thought = (text: string): AssistantBlock => ({ type: "thinking", text });
  const running = { call_id: "b1", name: "bash", arguments: { command: "bun test" }, output: "" };
  const live = (items: TimelineItem[], overrides: Partial<ConversationInput> = {}) => {
    const projector = new ConversationProjector();
    const input = fixtureInput({ items, agents: [], running: true, ...overrides });
    projector.advance(input, Infinity);
    return { projector, input };
  };

  it("merges a long work log into one row whatever its size", () => {
    const reads = Array.from({ length: 60 }, (_, index) =>
      call(`r${index}`, "read", { path: `src/f${index}.ts` }, "ok"),
    );
    const items = [prompt("p", 0), item("w", assistant(reads), at(1))];
    const projector = new ConversationProjector();
    const input = fixtureInput({ items, agents: [] });
    projector.advance(input, Infinity);
    const logs = projector.rows(input).filter((row) => row.kind === "worklog");
    expect(logs).toHaveLength(1);
    expect(logs[0]!.parts.flat()).toHaveLength(60);
    expect(workLog(logs[0]!)).toMatchObject([{ kind: "group", summary: "Read 60 files" }]);
  });

  it("puts the Working-for header after the active prompt and one live row in present tense", () => {
    const items = [
      prompt("p", 0),
      item(
        "w",
        assistant([
          thought("**Reading the test**\n\nFirst the spec."),
          call("r1", "read", { path: "e2e/login.spec.ts" }, "ok"),
          call("b1", "bash", { command: "bun test" }, null),
        ]),
        at(1),
      ),
    ];
    const { projector, input } = live(items, { runningTools: [running] });
    const entries = feedEntries(projector.rows(input), projector.turns, new Set(), null);
    expect(entries.map((entry) => entry.kind)).toEqual(["row", "row"]);
    const activity = liveActivity(projector.rows(input), { running: true, startedMs: null });
    const shown = feedEntries(projector.rows(input), projector.turns, new Set(), activity);
    expect(shown.map((entry) => entry.kind)).toEqual(["row", "working", "row"]);
    expect(shown[1]).toEqual({
      kind: "working",
      id: "live:working",
      startedMs: T0,
      compacting: false,
    });
    const row = shown[2]!;
    expect(row.kind === "row" && row.live).toMatchObject({
      label: "Running bun",
      thought: "Reading the test",
      fallback: null,
    });
    expect(entryHeight(shown[1]!, 370)).toBe(WORKING_HEIGHT);
    // The same live state hands the list the same entry.
    const again = feedEntries(projector.rows(input), projector.turns, new Set(), {
      ...activity,
    });
    expect(again[2]).toBe(row);
  });

  it("falls back to a Thinking row when nothing runs, and to the header alone while a reply streams", () => {
    const items = [
      prompt("p", 0),
      item("w", assistant([thought("Planning the fix. Then the docs.")]), at(1)),
    ];
    const { projector, input } = live(items);
    const rows = projector.rows(input);
    const thinking = feedEntries(
      rows,
      projector.turns,
      new Set(),
      liveActivity(rows, { running: true, startedMs: null }),
    );
    expect(thinking.at(-1)).toEqual({
      kind: "thinking",
      id: "live:thinking",
      thought: "Planning the fix.",
    });
    const streaming = live(items, { drafts: [draft("Fixed")] });
    const streamed = streaming.projector.rows(streaming.input);
    const tail = feedEntries(
      streamed,
      streaming.projector.turns,
      new Set(),
      liveActivity(streamed, { running: true, startedMs: null }),
    );
    expect(tail.map((entry) => entry.kind)).toEqual(["row", "working", "row", "row"]);
  });

  it("gives a folded turn's row its recorded changes, opening at its answer", () => {
    const items = [
      prompt("p", 0),
      item(
        "w",
        assistant([
          call(
            "e1",
            "edit",
            {
              perFileDiffPreview: [
                { path: "a.ts", diff: "@@ -1 +1 @@\n-a\n+b" },
                { path: "b.ts", diff: "@@ -1 +1,2 @@\n-c\n+d\n+e" },
              ],
            },
            "Applied",
          ),
        ]),
        at(1),
      ),
      item("final", assistant([{ type: "text", text: "Done." }]), at(2)),
      item("end", { kind: "turn_ended", end: "completed", retryable: false, error: null }, at(3)),
    ];
    const projector = new ConversationProjector();
    const input = fixtureInput({ items, agents: [] });
    projector.advance(input, Infinity);
    const entries = feedEntries(projector.rows(input), projector.turns, new Set());
    const fold = entries.find((entry) => entry.kind === "fold");
    expect(fold?.kind === "fold" && fold.files).toEqual({
      rowId: "final:0:0",
      count: 2,
      additions: 3,
      removals: 2,
    });
    expect(fold?.kind === "fold" && foldLabel(fold.fold)).toBe("Worked for 3.0s");
    // Unchanged turns hand the list the same fold entry.
    expect(feedEntries(projector.rows(input), projector.turns, new Set())).toContain(fold);
  });
});
