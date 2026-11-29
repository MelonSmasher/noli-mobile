import type { ShellItem, StreamItem, ThreadItem } from "@melonsmasher/noli-contracts";

import { toPosition } from "./position";
import {
  applyShellItems,
  applyThreadItems,
  EMPTY_SHELL,
  mergeHistory,
  type ThreadState,
  type ThreadView,
} from "./read-models";
import {
  assistant,
  messageQueue,
  project,
  prompt,
  replayAfter,
  shellJournal,
  snapshot,
  threadJournal,
  threadSummary,
  timelineItem,
} from "./testing/fixtures";
import { contractValidator } from "./testing/schema";

function view(state: ThreadState): ThreadView {
  if (state === null || "deleted" in state) throw new Error("expected a thread view");
  return state;
}

describe("fixtures", () => {
  it("are payloads the pinned contract schema accepts", () => {
    const validate = contractValidator("StreamItem");
    const items: StreamItem[] = [
      ...threadJournal(7, "t1", 300).map((item): StreamItem => ({ stream: "thread", item })),
      ...shellJournal(7, 200).map((item): StreamItem => ({ stream: "shell", item })),
    ];
    for (const item of items) {
      if (!validate(item)) throw new Error(JSON.stringify(validate.errors?.slice(0, 3)));
    }
    // Negative control: the validator rejects what the schema forbids.
    expect(validate({ stream: "thread", item: { type: "timeline", position: 3 } })).toBe(false);
  });
});

describe("thread read model", () => {
  const summary = threadSummary("t1", 10);
  const base = view(
    applyThreadItems(null, [
      snapshot(
        summary,
        [timelineItem("a", assistant("one")), timelineItem("b", assistant("two"))],
        10,
      ),
    ]),
  );

  it("upserts by id: a resent item replaces its row in place, a new one appends", () => {
    const changed = timelineItem("a", assistant("one, edited"));
    const next = view(
      applyThreadItems(base, [
        { type: "timeline", item: changed, position: 11 },
        { type: "timeline", item: timelineItem("c", assistant("three")), position: 12 },
      ]),
    );
    expect(next.items.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(next.items[0]).toBe(changed);
    expect(next.items[1]).toBe(base.items[1]);
    expect(next.position).toBe("12");
  });

  it("resumes exactly: state at a cursor plus the items after it equals the whole stream", () => {
    const journal = threadJournal(3, "t1", 200);
    const whole = view(applyThreadItems(null, journal));
    for (const cut of [1, 17, 64, 150, journal.length - 1]) {
      const atCursor = view(applyThreadItems(null, journal.slice(0, cut)));
      const resumed = view(applyThreadItems(atCursor, replayAfter(journal, atCursor.position)));
      expect(JSON.stringify(resumed)).toBe(JSON.stringify(whole));
    }
  });

  it("never duplicates an item, even when a replay overlaps what was applied", () => {
    const journal = threadJournal(4, "t1", 200);
    const once = view(applyThreadItems(null, journal));
    const twice = view(applyThreadItems(once, journal.slice(1)));
    const ids = twice.items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(once.items.map((item) => item.id).sort());
  });

  it("moves a steer to the end once it becomes a history entry", () => {
    const pending = timelineItem("s", prompt("steer", "steer"), { entry_id: null });
    const withSteer = view(
      applyThreadItems(base, [{ type: "timeline", item: pending, position: 11 }]),
    );
    const next = view(
      applyThreadItems(withSteer, [
        { type: "timeline", item: timelineItem("c", assistant("three")), position: 12 },
        { type: "timeline", item: { ...pending, entry_id: "entry-s" }, position: 13 },
      ]),
    );
    expect(next.items.map((item) => item.id)).toEqual(["a", "b", "c", "s"]);
  });

  it("drops items that leave the active path or belong to another binding", () => {
    const next = view(
      applyThreadItems(base, [
        { type: "timeline", item: { ...base.items[0]!, on_path: false }, position: 11 },
        {
          type: "timeline",
          item: timelineItem("x", assistant("other branch"), { binding_id: "binding-2" }),
          position: 12,
        },
      ]),
    );
    expect(next.items.map((item) => item.id)).toEqual(["b"]);
  });

  it("ignores a summary older than the one it has", () => {
    const next = view(
      applyThreadItems(base, [
        { type: "summary", thread: { ...summary, title: "stale", revision: 9 }, position: 11 },
      ]),
    );
    expect(next.thread.title).toBe(summary.title);
    expect(next.position).toBe("11");
  });

  it("orders revisions beyond 2^53 (exact strings) by value, not as text", () => {
    // Decoded mobile values above Number.MAX_SAFE_INTEGER stay decimal strings.
    const wide = (revision: string) => ({ ...summary, revision: revision as unknown as number });
    const at = view(
      applyThreadItems(base, [{ type: "summary", thread: wide("9999999999999999"), position: 11 }]),
    );
    const next = view(
      applyThreadItems(at, [
        { type: "summary", thread: { ...wide("10000000000000000"), title: "newer" }, position: 12 },
      ]),
    );
    expect(next.thread.title).toBe("newer");
    const shell = applyShellItems(EMPTY_SHELL, [
      { type: "thread", thread: { ...wide("10000000000000000"), title: "newer" }, position: 2 },
      { type: "thread", thread: { ...wide("9999999999999999"), title: "older" }, position: 3 },
    ]).view;
    expect(shell.threads.get(summary.id)?.title).toBe("newer");
  });

  it("marks the transcript incomplete when the conversation switches binding", () => {
    const next = view(
      applyThreadItems(base, [
        {
          type: "summary",
          thread: { ...summary, revision: 11, binding_id: "binding-2" },
          position: 11,
        },
      ]),
    );
    expect(next).toMatchObject({ items: [], before: null, incomplete: true });
    const merged = mergeHistory(next, {
      items: [timelineItem("z", assistant("branch"), { binding_id: "binding-2" })],
      before: "older",
    });
    expect(merged).toMatchObject({ before: "older", incomplete: false });
    expect(merged.items.map((item) => item.id)).toEqual(["z"]);
  });

  it("replaces the read model on a fresh snapshot, keeping earlier items it continues", () => {
    const older = view(
      applyThreadItems(base, [
        { type: "timeline", item: timelineItem("c", assistant("three")), position: 11 },
      ]),
    );
    const continuing = view(
      applyThreadItems(older, [
        snapshot(summary, [older.items[1]!, older.items[2]!], 20, { before: "cursor-b" }),
      ]),
    );
    expect(continuing.items.map((item) => item.id)).toEqual(["a", "b", "c"]);
    const unrelated = view(
      applyThreadItems(older, [snapshot(summary, [timelineItem("q", assistant("new"))], 21)]),
    );
    expect(unrelated.items.map((item) => item.id)).toEqual(["q"]);
    expect(unrelated.position).toBe("21");
  });

  it("keeps the queue as the server reports it and ends on deletion", () => {
    const queued = view(
      applyThreadItems(base, [{ type: "queued", queue: messageQueue(["later"]), position: 11 }]),
    );
    expect(queued.queued?.items.map((item) => item.text)).toEqual(["later"]);
    expect(applyThreadItems(queued, [{ type: "deleted", position: 12 }])).toEqual({
      deleted: true,
    });
  });

  it("keeps 64-bit positions from the mobile dialect exactly", () => {
    const item = {
      type: "synced",
      position: "18446744073709551615",
    } as unknown as ThreadItem;
    expect(view(applyThreadItems(base, [item])).position).toBe(toPosition("18446744073709551615"));
    expect(() => applyThreadItems(base, [{ type: "synced", position: 2 ** 60 }])).toThrow(
      /not an exact/,
    );
  });
});

describe("shell read model", () => {
  it("applies changes over a snapshot and reports deleted threads", () => {
    const items: ShellItem[] = [
      {
        type: "snapshot",
        reason: "initial",
        position: 1,
        projects: [project("p1")],
        threads: [threadSummary("t1", 1), threadSummary("t2", 1, { state: "archived" })],
      },
      { type: "thread", thread: threadSummary("t3", 2), position: 2 },
      { type: "thread", thread: threadSummary("t1", 0, { title: "stale" }), position: 3 },
      { type: "thread_deleted", thread_id: "t3", position: 4 },
      { type: "project_removed", project_id: "p1", position: 5 },
    ];
    const { view: shell, deletedThreads } = applyShellItems(EMPTY_SHELL, items);
    expect([...shell.threads.keys()]).toEqual(["t1"]);
    expect(shell.threads.get("t1")?.title).toBe("Thread t1");
    expect(shell.projects.size).toBe(0);
    expect(deletedThreads).toEqual(["t3"]);
    expect(shell.position).toBe("5");
  });

  it("archived threads leave the inbox", () => {
    const start = applyShellItems(EMPTY_SHELL, [
      {
        type: "snapshot",
        reason: "initial",
        position: 1,
        projects: [],
        threads: [threadSummary("t1", 1)],
      },
    ]).view;
    const next = applyShellItems(start, [
      { type: "thread", thread: threadSummary("t1", 2, { state: "archived" }), position: 2 },
    ]).view;
    expect(next.threads.has("t1")).toBe(false);
  });
});
