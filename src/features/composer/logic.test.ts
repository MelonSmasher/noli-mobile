import {
  contextReferenceSource,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";

import { joinSource, insertReference, splitSource } from "./chips";
import {
  composerPlaceholder,
  resolveDelivery,
  sendLabel,
  showsResume,
  showsStop,
  threadRunning,
  type ComposerMode,
} from "./delivery";
import {
  endQueueEdit,
  queueCommand,
  queueErrorMessage,
  queueMoveTarget,
  queuePreview,
  QUEUE_PREVIEW_CHARS,
} from "./queue";
import { DEFAULT_PREFERENCES, parsePreferences, PreferencesStore } from "./preferences";
import { liveFixture, threadFixture } from "./testing/fake-port";

const reference = (label: string, text = "excerpt"): ContextReference => ({
  version: 1,
  kind: "terminal",
  label,
  mode: "captured",
  text,
  source: { machineId: "m1", threadId: "t1" },
});

describe("delivery", () => {
  it("prompts when idle, steers by default while running, and the other control queues", () => {
    expect(resolveDelivery(false, "steer", false, true)).toBe("prompt");
    expect(resolveDelivery(true, "steer", false, true)).toBe("steer");
    expect(resolveDelivery(true, "steer", true, true)).toBe("queue");
    expect(resolveDelivery(true, "queue", true, true)).toBe("steer");
  });

  it("queues when the agent cannot be steered, whatever was chosen", () => {
    expect(resolveDelivery(true, "steer", false, false)).toBe("queue");
    expect(resolveDelivery(true, "queue", true, false)).toBe("queue");
  });

  it("is running only for a live process mid-turn, not while settling", () => {
    expect(threadRunning(threadFixture({ activity: "running" }), liveFixture())).toBe(true);
    expect(threadRunning(threadFixture({ activity: "settling" }), liveFixture())).toBe(false);
    expect(
      threadRunning(
        threadFixture({ activity: "running" }),
        liveFixture({ process: "stopped" } as never),
      ),
    ).toBe(false);
  });

  const mode = (overrides: Partial<ComposerMode>): ComposerMode => ({
    running: false,
    editing: false,
    sending: false,
    empty: false,
    held: false,
    delivery: "prompt",
    ...overrides,
  });

  it("uses desktop's labels and placeholders", () => {
    expect(sendLabel(mode({}))).toBe("Send message");
    expect(sendLabel(mode({ running: true, delivery: "steer" }))).toBe("Steer the running turn");
    expect(sendLabel(mode({ running: true, delivery: "queue" }))).toBe("Queue for after this turn");
    expect(sendLabel(mode({ editing: true }))).toBe("Save queued message");
    expect(sendLabel(mode({ held: true, empty: true }))).toBe("Resume queue");
    expect(composerPlaceholder(mode({}), null)).toBe(
      "Ask for changes, explore an idea, or attach images…",
    );
    expect(composerPlaceholder(mode({ running: true, delivery: "steer" }), null)).toBe(
      "Steer the running turn…",
    );
    expect(composerPlaceholder(mode({ editing: true }), null)).toBe("Edit queued message…");
    expect(composerPlaceholder(mode({}), { kind: "text", placeholder: null })).toBe(
      "Type your answer",
    );
  });

  it("shows Stop only while running with nothing typed, Resume only for a held queue while idle", () => {
    expect(showsStop(mode({ running: true, empty: true }))).toBe(true);
    expect(showsStop(mode({ running: true, empty: false }))).toBe(false);
    expect(showsResume(mode({ held: true, empty: true }))).toBe(true);
    expect(showsResume(mode({ held: true, empty: true, running: true }))).toBe(false);
  });
});

describe("queue", () => {
  it("keeps previews on one bounded line", () => {
    expect(queuePreview("a\n\n  b")).toBe("a b");
    const long = queuePreview("x".repeat(10_000));
    expect(long.length).toBe(QUEUE_PREVIEW_CHARS + 1);
    expect(long.endsWith("…")).toBe(true);
  });

  it("names the insertion point after removing the moved row", () => {
    const ids = ["a", "b", "c"];
    expect(queueMoveTarget(ids, "a", 2)).toBeNull();
    expect(queueMoveTarget(ids, "c", 0)).toBe("a");
    expect(queueMoveTarget(ids, "b", 1)).toBeUndefined();
    expect(queueMoveTarget(ids, "missing", 0)).toBeUndefined();
  });

  it("carries the revision the user saw on every revision-checked command", () => {
    expect(queueCommand("t1", 7, { kind: "remove", id: "q" })).toEqual({
      command: "queued.remove",
      thread_id: "t1",
      id: "q",
      expected_revision: 7,
    });
    expect(queueCommand("t1", 7, { kind: "move", id: "q", beforeId: null })).toMatchObject({
      expected_revision: 7,
      before_id: null,
    });
    expect(queueCommand("t1", 7, { kind: "steer", id: "q", turnId: "turn" })).toMatchObject({
      expected_revision: 7,
      turn_id: "turn",
    });
    expect(
      queueCommand("t1", 3, { kind: "edit", id: "q", text: "x", contextSource: null, images: [] }),
    ).toMatchObject({
      command: "queued.edit",
      expected_revision: 3,
    });
    expect(queueCommand("t1", 7, { kind: "resume" })).toEqual({
      command: "queued.resume",
      thread_id: "t1",
    });
  });

  it("keeps the edited text when a message is gone and nothing was stashed", () => {
    const stashed = { text: "", images: [] };
    const edited = { text: "edited", images: [] };
    expect(endQueueEdit(stashed, edited, "gone")).toBe(edited);
    expect(endQueueEdit(stashed, edited, "cancel")).toBe(stashed);
    expect(endQueueEdit({ text: "mine", images: [] }, edited, "gone").text).toBe("mine");
  });

  it("explains queue conflicts in its own words", () => {
    expect(queueErrorMessage("queued.gone", "x")).toMatch(/already started/);
    expect(queueErrorMessage("revision.stale", "x")).toMatch(/another device/);
    expect(queueErrorMessage("other", "server text")).toBe("server text");
  });
});

describe("chips", () => {
  it("separates context tokens from prose and joins them back to the same source", () => {
    const token = contextReferenceSource(reference("Output"));
    const source = `look at this ${token}`;
    const split = splitSource(source);
    expect(split.prose).toBe("look at this");
    expect(split.chips.map((chip) => chip.reference.label)).toEqual(["Output"]);
    expect(joinSource(split.prose, split.chips)).toBe(source);
  });

  it("leaves file links and skills inline", () => {
    expect(splitSource("see [a.ts](src/a.ts) /skill:x").prose).toBe(
      "see [a.ts](src/a.ts) /skill:x",
    );
  });

  it("refuses to insert into an open code literal, and over the 1 MiB delivery bound", () => {
    expect(() => insertReference("```\ncode", reference("A"))).toThrow(/Close the code literal/);
    let text = "";
    let refusal: unknown = null;
    for (let index = 0; index < 20 && !refusal; index++) {
      try {
        text = insertReference(text, reference(`R${index}`, "y".repeat(120 * 1024)));
      } catch (error) {
        refusal = error;
      }
    }
    expect(String(refusal)).toMatch(/1 MiB/);
    // What was accepted before the refusal is still a deliverable draft.
    expect(splitSource(text).chips.length).toBeGreaterThan(0);
  });

  it("refuses a record over 128 KiB", () => {
    expect(() => insertReference("", reference("big", "z".repeat(140 * 1024)))).toThrow(/128 KiB/);
  });
});

describe("preferences", () => {
  it("defaults to steering and falls back field by field on damaged values", () => {
    expect(parsePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(DEFAULT_PREFERENCES.followUpBehavior).toBe("steer");
    expect(parsePreferences("{")).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences('{"followUpBehavior":"queue","modelSort":"bogus"}')).toEqual({
      followUpBehavior: "queue",
      modelSort: "custom",
    });
  });

  it("saves changes and survives a write failure for the session", () => {
    const written: string[] = [];
    const store = new PreferencesStore({ read: () => null, write: (text) => written.push(text) });
    store.set({ followUpBehavior: "queue" });
    expect(JSON.parse(written[0]!)).toMatchObject({ followUpBehavior: "queue" });
    const failing = new PreferencesStore({
      read: () => null,
      write: () => {
        throw new Error("disk");
      },
    });
    failing.set({ modelSort: "name" });
    expect(failing.get().modelSort).toBe("name");
  });
});
