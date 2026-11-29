import type {
  InputState,
  LiveState,
  PromptState,
  SubagentInfo,
  TimelineItem,
} from "@melonsmasher/noli-contracts";
import { forgeChange } from "@melonsmasher/noli-presentation/forge";
import {
  snapshotChangeLabel,
  type ActivityEntry,
  type AgentExchangeRow,
  type ForgeChangeEntry,
  type WorkLogRow,
} from "@melonsmasher/noli-presentation/timeline";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { ScrollView } from "react-native";

import { STATUS_GLYPH_SIZE } from "../../../brand";
import { ENVIRONMENT, Providers } from "../__fixtures__/render";
import { CARET_COLUMN, ICON_COLUMN, LABEL_INSET } from "../parts";
import { AGENTS, forgeView, item, SNAPSHOT, T0 } from "../__fixtures__/timeline";
import { createConversationState, type ConversationState } from "../state/timeline-state";
import { ActivityDrawer, REVEAL_TTL_MS, revealWorkEntry } from "./ActivityDrawer";
import { InputCard, type InputBody } from "./InputCard";
import { SubagentCard, SubagentGroupCard } from "./SubagentCards";
import { TaskSnapshotCard } from "./TaskSnapshotCard";
import { RECEIPT_LABEL, TimelineItemView } from "./TimelineItemView";
import { ThinkingRow, WorkingHeader, workingFor } from "./LiveRows";
import { AgentExchange } from "./TurnRows";

process.env.TZ = "UTC";

async function draw(element: ReactElement) {
  await render(<Providers environment={{ ...ENVIRONMENT, agents: AGENTS }}>{element}</Providers>);
}

/** A row's one trailing glyph: exactly one, named `label`. */
function expectOneGlyph(rowTestID: string, label: string) {
  const row = screen.getByTestId(rowTestID);
  const glyphs = within(row).getAllByTestId(/\.status$/, { includeHiddenElements: true });
  expect(glyphs).toHaveLength(1);
  expect(glyphs[0]).toHaveProp("accessibilityLabel", label);
}

/** A work-log row that needs no look: no glyph at all, a done ✓ included (spec 3.4). */
function expectNoGlyph(rowTestID: string) {
  const row = screen.getByTestId(rowTestID);
  expect(within(row).queryAllByTestId(/\.status$/, { includeHiddenElements: true })).toHaveLength(
    0,
  );
}

/** One work log as the feed hands it to a row (`mergeWorkLogs`). */
const log = (...parts: ActivityEntry[][]): WorkLogRow => ({
  id: parts[0]![0]!.id,
  kind: "worklog",
  parts,
});

/** Every host element type under `node`. */
function hostTypes(node: { type: unknown; children: readonly unknown[] }): string[] {
  return [
    String(node.type),
    ...node.children.flatMap((child) =>
      typeof child === "object" && child !== null
        ? hostTypes(child as { type: unknown; children: readonly unknown[] })
        : [],
    ),
  ];
}

/** The label column's visible sentence. */
function expectSentence(rowTestID: string, text: string) {
  expect(within(screen.getByTestId(rowTestID)).getByText(text)).toBeOnTheScreen();
}

const tool = (
  id: string,
  block: Partial<Extract<ActivityEntry, { kind: "tool" }>["block"]>,
  running = false,
): ActivityEntry => ({
  id,
  kind: "tool",
  block: {
    type: "tool_call",
    call_id: id,
    name: "read",
    intent: "Reading the timeline rows",
    arguments: { path: "src/timeline.ts" },
    ...block,
  } as Extract<ActivityEntry, { kind: "tool" }>["block"],
  running: running ? { call_id: id, name: block.name ?? "read", arguments: {}, output: "" } : null,
});

describe("tool rows: T3's label, an attention glyph only, the intent in the open body", () => {
  it.each([
    ["running", {}, true, "Reading the timeline rows"],
    ["done", { result: { is_error: false, text: "ok" } }, false, null],
    [
      "failed",
      { result: { is_error: true, text: "no such file" } },
      false,
      "Couldn't finish reading the timeline rows",
    ],
    [
      "stopped",
      { result: { is_error: false, text: "", interruption: "queued" } },
      false,
      "Stopped reading the timeline rows",
    ],
    [
      "stopped before it started",
      { result: { is_error: false, text: "", interruption: "not_started" } },
      false,
      "Didn't start reading the timeline rows",
    ],
  ] as const)("%s", async (_, block, running, glyph) => {
    await draw(<ActivityDrawer row={log([tool("t1", block as never, running)])} />);
    expectSentence("tool.t1", "Read src/timeline.ts");
    if (glyph) expectOneGlyph("tool.t1", glyph);
    else expectNoGlyph("tool.t1");
  });

  it("waits on a task with the clock, labelled by what it waits for", async () => {
    await draw(
      <ActivityDrawer
        row={log([
          tool("t1", { name: "bash", intent: "", arguments: { command: "gh run watch 12" } }, true),
        ])}
      />,
    );
    expectSentence("tool.t1", "Watching the CI run");
    expectOneGlyph("tool.t1", "Watching the CI run");
  });

  it("labels a search T3's way", async () => {
    await draw(
      <ActivityDrawer
        row={log([
          tool("t2", {
            intent: "",
            name: "grep",
            arguments: { pattern: "value", path: "src" },
            result: { is_error: false, text: "" },
          }),
        ])}
      />,
    );
    expectSentence("tool.t2", "Searched value in src");
  });

  it("opens to the agent's intent in its tense, then the arguments", async () => {
    await draw(
      <ActivityDrawer
        row={log([
          tool("t1", {
            name: "bash",
            intent: "Reproducing the flake",
            arguments: { command: "bun test --repeat 20" },
            result: { is_error: true, text: "3 fail" },
          }),
        ])}
      />,
    );
    expect(screen.queryByTestId("tool.t1.intent")).toBeNull();
    await fireEvent.press(screen.getByTestId("tool.t1"));
    expect(screen.getByTestId("tool.t1.intent")).toHaveTextContent(
      "Couldn't finish reproducing the flake",
    );
    // The body leads with the intent; the label stays the command.
    expectSentence("tool.t1", "bun test --repeat 20");
  });
});

describe("shell commands", () => {
  const bash = (exit: number | null): ActivityEntry => ({
    id: "b1",
    kind: "item",
    label: "bash",
    item: item("b1", { kind: "bash", command: "bun test", output: "", exit_code: exit }),
  });
  it.each([
    [0, null],
    [2, "Couldn't finish running a shell command. It exited with code 2"],
    [null, "May not have finished running a shell command"],
  ] as const)("exit %s", async (exit, glyph) => {
    await draw(<ActivityDrawer row={log([bash(exit)])} />);
    expectSentence("tool.b1", "bun test");
    if (glyph) expectOneGlyph("tool.b1", glyph);
    else expectNoGlyph("tool.b1");
  });
});

describe("thoughts and notes keep a header in their own words", () => {
  it.each([true, false])(
    "a thought (active %s) reads as its text, opening to it",
    async (active) => {
      await draw(
        <ActivityDrawer
          row={log([
            { id: "d1", kind: "detail", label: "Thinking", text: "Planning the rows.", active },
          ])}
        />,
      );
      expectSentence("work.group:d1", "Planning the rows.");
      expectNoGlyph("work.group:d1");
      expect(screen.queryByTestId("work.group:d1.thoughts")).toBeNull();
      await fireEvent.press(screen.getByTestId("work.group:d1"));
      expect(screen.getByTestId("work.group:d1.thoughts")).toBeOnTheScreen();
    },
  );

  it("names an advisor note by its severity", async () => {
    await draw(
      <ActivityDrawer
        row={log([
          {
            id: "d2",
            kind: "detail",
            label: "Advisory",
            text: "Check the test.",
            severity: "concern",
          },
        ])}
      />,
    );
    expectSentence("work.group:d2", "Advisor raised a concern");
  });

  it("gives a plain note no glyph", async () => {
    await draw(
      <ActivityDrawer row={log([{ id: "d3", kind: "detail", label: "Note", text: "A note." }])} />,
    );
    expectNoGlyph("work.group:d3");
  });
});

describe("work groups (T3 work-toggle header)", () => {
  const ok = { result: { is_error: false, text: "ok" } };
  const failed = { result: { is_error: true, text: "exit 1" } };
  const reads = (count: number, from = 0) =>
    Array.from({ length: count }, (_, index) =>
      tool(`r${from + index}`, { ...ok, arguments: { path: `src/f${from + index}.ts` } }),
    );
  const run = (id: string, outcome: typeof ok) =>
    tool(id, { ...outcome, name: "bash", intent: "", arguments: { command: `bun test ${id}` } });

  it("reads as T3's summary, closed, with no ✕ while the latest tool passed", async () => {
    await draw(<ActivityDrawer row={log([...reads(2), run("b1", failed), run("b2", ok)])} />);
    expectSentence("work.group:r0", "Read 2 files and ran 2 commands");
    expectNoGlyph("work.group:r0");
    expect(screen.getByTestId("work.group:r0")).toHaveProp("accessibilityState", {
      expanded: false,
      disabled: false,
    });
    expect(screen.queryByTestId("tool.r0")).toBeNull();
  });

  it("shows the ✕ when the latest tool failed, and says so", async () => {
    await draw(<ActivityDrawer row={log([...reads(2), run("b1", ok), run("b2", failed)])} />);
    expectOneGlyph("work.group:r0", "A tool call failed");
    expect(screen.getByTestId("work.group:r0").props.accessibilityLabel).toMatch(
      /^Read 2 files and ran 2 commands, a tool call failed$/,
    );
  });

  it("opens to its entries' own rows, done ones without a glyph", async () => {
    await draw(<ActivityDrawer row={log([...reads(2), run("b1", failed)])} />);
    await fireEvent.press(screen.getByTestId("work.group:r0"));
    expectSentence("tool.r0", "Read src/f0.ts");
    expectNoGlyph("tool.r0");
    expectSentence("tool.b1", "bun test b1");
    expectOneGlyph("tool.b1", "Couldn't finish running a command");
  });

  it("mounts only the parts of a long open list near its 256 px viewport", async () => {
    await draw(<ActivityDrawer row={log(reads(24), reads(24, 24), reads(24, 48))} />);
    await fireEvent.press(screen.getByTestId("work.group:r0"));
    expect(screen.getByTestId("tool.r0")).toBeOnTheScreen();
    expect(screen.queryByTestId("tool.r24")).toBeNull();
    expect(screen.getByTestId("work.group:r0.gap.1")).toHaveStyle({ height: 24 * 32 });
    expect(screen.getByTestId("work.group:r0.gap.2")).toBeOnTheScreen();
    expect(screen.getByTestId("work.group:r0.list")).toHaveStyle({ maxHeight: 256 });
  });

  it("opens at an entry find reveals, and scrolls an open list to one", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const row = log(reads(24), reads(24, 24), reads(24, 48));
      await render(
        <Providers environment={{ ...ENVIRONMENT, agents: AGENTS }} state={state}>
          <ActivityDrawer row={row} />
        </Providers>,
      );
      // Closed, the group opens at the entry: its part is mounted, the list's start is not.
      await act(async () => revealWorkEntry(state, row, "r60"));
      expect(screen.getByTestId("work.group:r0")).toHaveProp(
        "accessibilityState",
        expect.objectContaining({ expanded: true }),
      );
      expect(screen.getByTestId("tool.r60")).toBeOnTheScreen();
      expect(screen.queryByTestId("tool.r0")).toBeNull();
      await fireEvent(screen.getByTestId("work.group:r0.list"), "contentSizeChange", 0, 72 * 32);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 60 * 32, animated: false });
      // Open, the list scrolls to the entry.
      await act(async () => revealWorkEntry(state, row, "r30"));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 30 * 32, animated: true });
    } finally {
      scrollTo.mockRestore();
    }
  });

  /** A layout event giving `testID` its top and height. */
  const layout = (testID: string, y: number, height: number) =>
    fireEvent(screen.getByTestId(testID), "layout", {
      nativeEvent: { layout: { x: 0, y, width: 320, height } },
    });
  async function drawWith(state: ConversationState, row: WorkLogRow) {
    await render(
      <Providers environment={{ ...ENVIRONMENT, agents: AGENTS }} state={state}>
        <ActivityDrawer row={row} />
      </Providers>,
    );
  }

  it("reveals an entry where it is measured, below an expanded tool, not 32 px a row", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const row = log(reads(24), reads(24, 24), reads(24, 48));
      await drawWith(state, row);
      await fireEvent.press(screen.getByTestId("work.group:r0"));
      // r0 is open: its details push every later entry of the first part 400 px down.
      await layout("work.group:r0.part.0", 0, 24 * 32 + 400);
      await layout("work.group:r0.entry.r10", 10 * 32 + 400, 32);
      await act(async () => revealWorkEntry(state, row, "r10"));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 10 * 32 + 400, animated: true });
      // An entry of a part not yet mounted: estimated at once, corrected once it is laid out.
      await act(async () => revealWorkEntry(state, row, "r30"));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 24 * 32 + 400 + 6 * 32, animated: true });
      await fireEvent.scroll(screen.getByTestId("work.group:r0.list"), {
        nativeEvent: {
          contentOffset: { y: 24 * 32 + 400 + 6 * 32 },
          layoutMeasurement: { height: 256 },
          contentSize: { height: 72 * 32 + 400 },
        },
      });
      await layout("work.group:r0.entry.r30", 6 * 32 + 90, 32);
      expect(scrollTo).toHaveBeenLastCalledWith({
        y: 24 * 32 + 400 + 6 * 32 + 90,
        animated: false,
      });
    } finally {
      scrollTo.mockRestore();
    }
  });

  it("reopens where the reader left it, read against the layout it was left in", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const row = log(reads(24), reads(24, 24), reads(24, 48));
      await drawWith(state, row);
      await fireEvent.press(screen.getByTestId("work.group:r0"));
      // The first part holds an expanded tool: 2,000 px, and the reader is inside it.
      await layout("work.group:r0.part.0", 0, 2000);
      await fireEvent.scroll(screen.getByTestId("work.group:r0.list"), {
        nativeEvent: {
          contentOffset: { y: 1900 },
          layoutMeasurement: { height: 256 },
          contentSize: { height: 2000 + 48 * 32 },
        },
      });
      await fireEvent.press(screen.getByTestId("work.group:r0"));
      await fireEvent.press(screen.getByTestId("work.group:r0"));
      // Reopened, the first part is where 1,900 px falls, not the third (32 px a row).
      expect(screen.getByTestId("tool.r20")).toBeOnTheScreen();
      expect(screen.queryByTestId("tool.r60")).toBeNull();
      await fireEvent(
        screen.getByTestId("work.group:r0.list"),
        "contentSizeChange",
        0,
        2000 + 48 * 32,
      );
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 1900, animated: false });
    } finally {
      scrollTo.mockRestore();
    }
  });

  it("forgets a windowed-out part's layout once an entry in it changes, and reveals in view", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const row = log(reads(24), reads(24, 24), reads(24, 48));
      const view = await render(
        <Providers environment={{ ...ENVIRONMENT, agents: AGENTS }} state={state}>
          <ActivityDrawer row={row} />
        </Providers>,
      );
      await fireEvent.press(screen.getByTestId("work.group:r0"));
      // r0 is expanded with a long running output: its part is 400 px taller.
      await layout("work.group:r0.part.0", 0, 24 * 32 + 400);
      // The reader scrolls on to the second part, which windows the first out.
      await fireEvent.scroll(screen.getByTestId("work.group:r0.list"), {
        nativeEvent: {
          contentOffset: { y: 24 * 32 + 400 + 12 * 32 },
          layoutMeasurement: { height: 256 },
          contentSize: { height: 72 * 32 + 400 },
        },
      });
      await layout("work.group:r0.part.1", 0, 24 * 32);
      await layout("work.group:r0.entry.r30", 6 * 32, 32);
      expect(screen.queryByTestId("work.group:r0.part.0")).toBeNull();
      // r0's result arrives off screen: the projector replaces the entry and its output collapses.
      const settled = log(
        [
          tool("r0", { result: { is_error: false, text: "ok" }, arguments: { path: "src/f0.ts" } }),
          ...row.parts[0]!.slice(1),
        ],
        [...row.parts[1]!],
        [...row.parts[2]!],
      );
      await view.rerender(
        <Providers environment={{ ...ENVIRONMENT, agents: AGENTS }} state={state}>
          <ActivityDrawer row={settled} />
        </Providers>,
      );
      // The first part stands at its closed rows again, so r30 lies 24 rows plus 6 down.
      expect(screen.getByTestId("work.group:r0.gap.0")).toHaveStyle({ height: 24 * 32 });
      await act(async () => revealWorkEntry(state, settled, "r30"));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 24 * 32 + 6 * 32, animated: true });
    } finally {
      scrollTo.mockRestore();
    }
  });

  /** A scroll of the list to `y`, as the reader or a reveal leaves it. */
  const scrollList = (y: number, content = 72 * 32) =>
    fireEvent.scroll(screen.getByTestId("work.group:r0.list"), {
      nativeEvent: {
        contentOffset: { y },
        layoutMeasurement: { height: 256 },
        contentSize: { height: content },
      },
    });

  it("completes a reveal into the last part of an unopened log, and a later scroll up keeps the reader", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const row = log(reads(24), reads(24, 24), reads(24, 48));
      await drawWith(state, row);
      await act(async () => revealWorkEntry(state, row, "r60"));
      expect(screen.queryByTestId("work.group:r0.part.0")).toBeNull();
      // Only the last part mounts; the target's own layout completes the reveal.
      await layout("work.group:r0.part.2", 48 * 32, 24 * 32);
      await layout("work.group:r0.entry.r60", 12 * 32, 32);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 48 * 32 + 12 * 32, animated: false });
      const calls = scrollTo.mock.calls.length;
      // The reader scrolls up: earlier parts mount and lay out, and nothing pulls back to the hit.
      await scrollList(20 * 32);
      await layout("work.group:r0.part.0", 0, 24 * 32 + 400);
      await layout("work.group:r0.part.1", 24 * 32 + 400, 24 * 32);
      expect(scrollTo.mock.calls.length).toBe(calls);
    } finally {
      scrollTo.mockRestore();
    }
  });

  it("drops a pending reveal when the reader drags the list", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const row = log(reads(24), reads(24, 24), reads(24, 48));
      await drawWith(state, row);
      await fireEvent.press(screen.getByTestId("work.group:r0"));
      // Open at the top, a reveal into the unmounted last part is pending on its estimate.
      await act(async () => revealWorkEntry(state, row, "r60"));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 48 * 32 + 12 * 32, animated: true });
      const calls = scrollTo.mock.calls.length;
      await fireEvent(screen.getByTestId("work.group:r0.list"), "scrollBeginDrag");
      await scrollList(48 * 32);
      await layout("work.group:r0.part.2", 48 * 32, 24 * 32 + 90);
      await layout("work.group:r0.entry.r60", 12 * 32 + 90, 32);
      expect(scrollTo.mock.calls.length).toBe(calls);
    } finally {
      scrollTo.mockRestore();
    }
  });

  it("drops a pending reveal whose entry is gone", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const row = log(reads(24), reads(24, 24), reads(24, 48));
      const draw = (current: WorkLogRow) => (
        <Providers environment={{ ...ENVIRONMENT, agents: AGENTS }} state={state}>
          <ActivityDrawer row={current} />
        </Providers>
      );
      const view = await render(draw(row));
      await fireEvent.press(screen.getByTestId("work.group:r0"));
      await act(async () => revealWorkEntry(state, row, "r60"));
      const calls = scrollTo.mock.calls.length;
      // r60 leaves the log; the next layout finds no target and drops the reveal.
      await view.rerender(draw(log([...row.parts[0]!], [...row.parts[1]!], reads(12, 48))));
      await layout("work.group:r0.part.0", 0, 24 * 32);
      // Back again later, it is not scrolled to.
      await view.rerender(draw(row));
      await scrollList(48 * 32);
      await layout("work.group:r0.part.2", 48 * 32, 24 * 32);
      await layout("work.group:r0.entry.r60", 12 * 32, 32);
      expect(scrollTo.mock.calls.length).toBe(calls);
    } finally {
      scrollTo.mockRestore();
    }
  });

  it("drops a pending reveal on a scroll it didn't make, not only a drag", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const row = log(reads(24), reads(24, 24), reads(24, 48));
      await drawWith(state, row);
      await fireEvent.press(screen.getByTestId("work.group:r0"));
      await act(async () => revealWorkEntry(state, row, "r60"));
      // The reveal's own scroll arrives, then the list moves elsewhere without a drag.
      await scrollList(48 * 32 + 12 * 32);
      const calls = scrollTo.mock.calls.length;
      await scrollList(5 * 32);
      await scrollList(48 * 32);
      await layout("work.group:r0.part.2", 48 * 32, 24 * 32);
      await layout("work.group:r0.entry.r60", 12 * 32, 32);
      expect(scrollTo.mock.calls.length).toBe(calls);
    } finally {
      scrollTo.mockRestore();
    }
  });

  it("lets a pending reveal lapse after two seconds", async () => {
    jest.useFakeTimers();
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const row = log(reads(24), reads(24, 24), reads(24, 48));
      await drawWith(state, row);
      await fireEvent.press(screen.getByTestId("work.group:r0"));
      await act(async () => revealWorkEntry(state, row, "r60"));
      const calls = scrollTo.mock.calls.length;
      await act(async () => jest.advanceTimersByTime(REVEAL_TTL_MS));
      // Its target lays out later: the reader is left where they are.
      await layout("work.group:r0.part.0", 0, 24 * 32);
      expect(scrollTo.mock.calls.length).toBe(calls);
    } finally {
      scrollTo.mockRestore();
      jest.useRealTimers();
    }
  });

  it("lands a thought reveal on its target when an earlier thought lays out first", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const thoughts: ActivityEntry[] = ["d1", "d2", "d3"].map((id) => ({
        id,
        kind: "detail",
        label: "Thinking",
        text: `**Step ${id}**\n\nA long thought.`,
      }));
      const row = log(thoughts);
      await drawWith(state, row);
      await act(async () => revealWorkEntry(state, row, "d3"));
      await layout("work.group:d1.entry.d1", 0, 250);
      await layout("work.group:d1.entry.d3", 500, 250);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 500, animated: false });
    } finally {
      scrollTo.mockRestore();
    }
  });

  it("reveals a thought in a thoughts-only group, opening and while open", async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    try {
      const state = createConversationState();
      const thoughts: ActivityEntry[] = ["d1", "d2", "d3"].map((id) => ({
        id,
        kind: "detail",
        label: "Thinking",
        text: `**Step ${id}**\n\nA long thought.`,
      }));
      const row = log(thoughts);
      await drawWith(state, row);
      await act(async () => revealWorkEntry(state, row, "d3"));
      expect(screen.getByTestId("work.group:d1.thoughts")).toBeOnTheScreen();
      await layout("work.group:d1.entry.d3", 500, 250);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 500, animated: false });
      await layout("work.group:d1.entry.d2", 250, 250);
      await act(async () => revealWorkEntry(state, row, "d2"));
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 250, animated: true });
    } finally {
      scrollTo.mockRestore();
    }
  });
});

describe("the live row (T3 work-live)", () => {
  const thought: ActivityEntry = {
    id: "th",
    kind: "detail",
    label: "Thinking",
    text: "**Launching reviewers**\n\nThen the suite.",
  };
  const bun = tool("b1", { name: "bash", intent: "", arguments: { command: "bun test" } }, true);

  it("collapses the trailing work into one present-tense row under the latest thought", async () => {
    await draw(
      <ActivityDrawer
        row={log([thought, bun])}
        live={{
          liveItemId: "group:th",
          label: "Running bun",
          thought: "Launching reviewers",
          fallback: null,
        }}
      />,
    );
    expect(screen.getByTestId("live.thought")).toHaveTextContent("Launching reviewers");
    expectSentence("work.group:th", "Running bun");
    expectOneGlyph("work.group:th", "In progress");
  });

  it("is a single tool's own row when the log holds one", async () => {
    await draw(
      <ActivityDrawer
        row={log([bun])}
        live={{ liveItemId: "b1", label: "Running bun", thought: null, fallback: null }}
      />,
    );
    expectSentence("tool.b1", "Running bun");
    expect(screen.queryByTestId("live.thought")).toBeNull();
  });

  it("stands in as Thinking for a failed latest tool, opening the failed group", async () => {
    const broken = tool("b2", {
      name: "bash",
      intent: "",
      arguments: { command: "bun test" },
      result: { is_error: true, text: "exit 1" },
    });
    await draw(
      <ActivityDrawer
        row={log([broken])}
        live={{ liveItemId: "b2", label: "Thinking", thought: null, fallback: "thinking" }}
      />,
    );
    expectSentence("work.thinking:b2", "Thinking");
    await fireEvent.press(screen.getByTestId("work.thinking:b2"));
    expectOneGlyph("tool.b2", "Couldn't finish running a command");
  });

  it("reveals a failed tool find matches behind the Thinking row", async () => {
    const broken = tool("b2", {
      name: "bash",
      intent: "",
      arguments: { command: "bun test" },
      result: { is_error: true, text: "exit 1" },
    });
    const row = log([broken]);
    const live = {
      liveItemId: "b2",
      label: "Thinking",
      thought: null,
      fallback: "thinking",
    } as const;
    const state = createConversationState();
    await render(
      <Providers environment={{ ...ENVIRONMENT, agents: AGENTS }} state={state}>
        <ActivityDrawer row={row} live={live} />
      </Providers>,
    );
    expect(screen.queryByTestId("tool.b2")).toBeNull();
    await act(async () => revealWorkEntry(state, row, "b2", live));
    expect(screen.getByTestId("work.thinking:b2")).toHaveProp(
      "accessibilityState",
      expect.objectContaining({ expanded: true }),
    );
    expect(screen.getByTestId("tool.b2")).toBeOnTheScreen();
  });
});

describe("live rows outside a work log", () => {
  it("counts Working for from the turn's start, T3's way", async () => {
    jest.useFakeTimers({ now: T0 + 63_000 });
    try {
      await draw(<WorkingHeader startedMs={T0} compacting={false} />);
      expect(screen.getByTestId("live.working")).toHaveTextContent("Working for 1m 3s");
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps ticking each second after an hour", async () => {
    jest.useFakeTimers({ now: T0 + 3_725_000 });
    try {
      await draw(<WorkingHeader startedMs={T0} compacting={false} />);
      expect(screen.getByTestId("live.working")).toHaveTextContent("Working for 1h 2m 5s");
      await act(async () => jest.advanceTimersByTime(1000));
      expect(screen.getByTestId("live.working")).toHaveTextContent("Working for 1h 2m 6s");
    } finally {
      jest.useRealTimers();
    }
  });

  it("reads Compacting… while the agent compacts", async () => {
    await draw(<WorkingHeader startedMs={T0} compacting />);
    expect(screen.getByTestId("live.working")).toHaveTextContent("Compacting…");
  });

  it("falls back to a Thinking row under the latest thought", async () => {
    await draw(<ThinkingRow thought="Reading the login test." />);
    expect(screen.getByTestId("live.thought")).toHaveTextContent("Reading the login test.");
    expect(screen.getByTestId("live.thinking")).toHaveTextContent(/Thinking$/);
  });

  it("words a working timer under a minute in seconds, then as T3 durations", () => {
    expect([0, 9_999, 59_999, 63_000, 3_725_000].map(workingFor)).toEqual([
      "0s",
      "9s",
      "59s",
      "1m 3s",
      "1h 2m 5s",
    ]);
  });
});

describe("forge writes", () => {
  const entry = (state: "pending" | "consumed"): ForgeChangeEntry => {
    const body: InputBody = {
      kind: "input",
      request_id: `forge-${state}`,
      title: "Approve a forge write",
      state: state === "pending" ? "live" : "answered",
      answer: null,
      prompt: { kind: "forge_approval", approval: forgeView(state) },
    } as InputBody;
    return {
      id: `f-${state}`,
      kind: "item",
      label: "forge",
      item: item(`f-${state}`, body),
      change: forgeChange(body)!,
    };
  };

  it("words a confirmed write in the past, with one glyph and a bare forge mark", async () => {
    await draw(<ActivityDrawer row={log([entry("consumed")])} />);
    const change = entry("consumed").change;
    expect(change.text).toMatch(/^Added /);
    expectOneGlyph("forge.f-consumed.head", change.description);
    // The identity icon is the forge's own mark: one SVG, no status badge beside it.
    expect(screen.queryByText(/Approved, not sent|Awaiting approval/)).toBeNull();
  });

  it("points a pending write at the message dock, and expires it at its deadline", async () => {
    jest.useFakeTimers({ now: T0 + 60_000 });
    try {
      await draw(<ActivityDrawer row={log([entry("pending")])} />);
      const change = entry("pending").change;
      expect(change.status).toBe("waiting");
      expectOneGlyph(
        "forge.f-pending.head",
        `${change.description}. Review it in the message dock`,
      );
      await act(async () => jest.advanceTimersByTime(10 * 60_000));
      const glyphs = within(screen.getByTestId("forge.f-pending.head")).getAllByTestId(
        /\.status$/,
        { includeHiddenElements: true },
      );
      expect(glyphs).toHaveLength(1);
      expect(glyphs[0]!.props.accessibilityLabel).toMatch(/expired/i);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("input requests: the kind's icon, the state in the glyph only", () => {
  const body = (state: InputState, answer: string | null = null): InputBody =>
    ({
      kind: "input",
      request_id: `i-${state}`,
      title: "Continue?",
      state,
      answer,
      prompt: { kind: "confirm", message: "Keep going?" },
    }) as InputBody;
  it.each([
    ["live", null, "Waiting for your answer"],
    ["answered", "Yes", "Answered"],
    ["cancelled", null, "Dismissed without an answer"],
    ["expired", null, "Expired without an answer"],
  ] as const)("%s", async (state, answer, label) => {
    await draw(<InputCard body={body(state, answer)} />);
    expectOneGlyph(`input.i-${state}.head`, label);
    expect(screen.queryByText(label)).toBeNull();
  });
});

describe("prompts and receipts", () => {
  const prompt = (state: PromptState, delivery: "prompt" | "steer" = "prompt"): TimelineItem =>
    item(`p-${state}`, { kind: "prompt", delivery, state, text: "Do it.", images: [] });
  it.each([
    ["pending", "Sending"],
    ["delivering", "Delivering"],
    ["failed", "Couldn't send"],
    ["unknown", "May not have been delivered"],
    ["cancelled", "Cancelled before it was delivered"],
  ] as const)("%s", async (state, label) => {
    await draw(<TimelineItemView item={prompt(state)} />);
    expect(screen.getAllByRole("image", { name: label })).toHaveLength(1);
  });

  it("gives a sent steer no tick, and words how it reached the agent above the bubble", async () => {
    await draw(<TimelineItemView item={prompt("sent", "steer")} />);
    expect(screen.queryByRole("image", { name: "Delivered to the agent" })).toBeNull();
    expect(screen.getByLabelText("Steered the agent while it worked")).toHaveTextContent("Steer");
  });

  it.each([
    ["queued", "Waiting to be received"],
    ["failed", "Couldn't deliver"],
    ["partial", "Only some recipients received this"],
  ] as const)("a %s receipt is one glyph", async (receipt, label) => {
    await draw(
      <TimelineItemView
        item={item("m1", { kind: "user_message", text: "Hello" } as TimelineItem["body"])}
        annotation={{ kind: "communication", label: "To scout", receipt }}
      />,
    );
    expect(screen.getAllByRole("image", { name: label })).toHaveLength(1);
    expect(screen.queryByText(label)).toBeNull();
  });

  it.each(["delivered", "saved"] as const)("a %s receipt shows no glyph", async (receipt) => {
    await draw(
      <TimelineItemView
        item={item("m1", { kind: "user_message", text: "Hello" } as TimelineItem["body"])}
        annotation={{ kind: "communication", label: "To scout", receipt }}
      />,
    );
    expect(screen.queryByRole("image", { name: RECEIPT_LABEL[receipt] })).toBeNull();
  });
});

describe("task snapshots and exchanges", () => {
  it("gives an observed issue change one done glyph", async () => {
    await draw(<TaskSnapshotCard id="s1" change={SNAPSHOT} />);
    expectOneGlyph("task-snapshot.s1.head", snapshotChangeLabel(SNAPSHOT));
  });

  it("names an exchange's receipts in one glyph", async () => {
    const exchange = {
      kind: "exchange",
      id: "x1",
      participants: ["Noli", "scout"],
      messages: [
        {
          id: "x1:0",
          item: item("x1m", {
            kind: "assistant",
            aborted: false,
            blocks: [{ type: "text", text: "Hi" }],
            model: null,
          }),
          annotation: { kind: "communication", label: "To scout", receipt: "failed" },
        },
      ],
    } as unknown as AgentExchangeRow;
    await draw(<AgentExchange exchange={exchange} />);
    const glyphs = within(screen.getByTestId("exchange.x1.head")).getAllByTestId(/\.status$/, {
      includeHiddenElements: true,
    });
    expect(glyphs).toHaveLength(1);
    expect(glyphs[0]!.props.accessibilityLabel).toMatch(/deliver/i);
  });
});

describe("sub-agents: avatar without a badge, the state in the glyph", () => {
  const agent = (status: string, overrides: Partial<SubagentInfo> = {}): SubagentInfo => ({
    ...AGENTS[1]!,
    id: `a-${status}`,
    status,
    ...overrides,
  });

  it.each([
    ["done", "Finished its work"],
    ["failed", "Failed"],
    ["stopped", "Was stopped"],
  ] as const)("a %s wake card", async (status, label) => {
    await draw(
      <SubagentCard agent={agent("completed")} notification={{ status, createdMs: 0 }} compact />,
    );
    expectOneGlyph("agent.a-completed", label);
    // A named agent's avatar is its initial only: no status badge (an SVG) on it.
    expect(hostTypes(screen.getByTestId("agent.a-completed.avatar"))).not.toContain("RNSVGSvgView");
  });

  it("a launched agent's glyph says where it is now", async () => {
    await draw(<SubagentCard agent={agent("running", { state: "running" })} compact />);
    const glyph = within(screen.getByTestId("agent.a-running")).getAllByTestId(/\.status$/, {
      includeHiddenElements: true,
    });
    expect(glyph).toHaveLength(1);
  });

  it("a group has one glyph for all its members", async () => {
    await draw(<SubagentGroupCard id="g1" agents={[agent("running"), agent("completed")]} />);
    const glyphs = within(screen.getByTestId("agents.g1.head")).getAllByTestId(/\.status$/, {
      includeHiddenElements: true,
    });
    expect(glyphs).toHaveLength(1);
  });

  const group = (id: string, members: SubagentInfo[], live = false) =>
    render(
      <Providers
        environment={{
          ...ENVIRONMENT,
          agents: members,
          live: live ? ({ process: "live" } as LiveState) : null,
        }}
      >
        <SubagentGroupCard id={id} agents={members} />
      </Providers>,
    );

  it("a group whose members all finished shows no glyph and dims while closed", async () => {
    await group("g2", [
      agent("completed"),
      agent("completed", { id: "a-other", agent: "reviewer" }),
    ]);
    expect(
      within(screen.getByTestId("agents.g2.head")).queryAllByTestId(/\.status$/, {
        includeHiddenElements: true,
      }),
    ).toHaveLength(0);
    expect(screen.getByTestId("agents.g2")).toHaveStyle({ opacity: 0.55 });
    await fireEvent.press(screen.getByTestId("agents.g2.head"));
    expect(screen.getByTestId("agents.g2")).not.toHaveStyle({ opacity: 0.55 });
  });

  it("a working group is not dimmed and stacks at most three avatars, then +N", async () => {
    const members = ["a", "b", "c", "d", "e"].map((name, index) =>
      index
        ? agent("completed", { id: `m-${name}`, agent: `agent-${name}` })
        : agent("running", { id: `m-${name}`, agent: `agent-${name}`, state: "running" }),
    );
    await group("g3", members, true);
    expect(screen.getByTestId("agents.g3")).not.toHaveStyle({ opacity: 0.55 });
    const stack = screen.getByTestId("agents.g3.avatars", { includeHiddenElements: true });
    expect(within(stack).getByText("+2", { includeHiddenElements: true })).toBeTruthy();
  });
});

describe("one icon column for every row kind", () => {
  it("puts the icon, label, glyph and caret in the same fixed columns", async () => {
    await draw(
      <>
        <ActivityDrawer row={log([tool("c1", { result: { is_error: false, text: "ok" } })])} />
        <ActivityDrawer
          row={log([
            { id: "c2", kind: "detail", label: "Thinking", text: "Planning.", active: false },
          ])}
        />
        <InputCard
          body={
            {
              kind: "input",
              request_id: "c3",
              title: "Continue?",
              state: "answered",
              answer: "Yes",
              prompt: { kind: "confirm", message: "Keep going?" },
            } as InputBody
          }
        />
        <TaskSnapshotCard id="c4" change={SNAPSHOT} />
        <SubagentCard agent={AGENTS[1]!} compact />
      </>,
    );
    const columns = (id: string) => {
      const head = screen.getByTestId(id, { includeHiddenElements: true });
      // Disclosure rows wrap their columns in the pressable; read the four columns either way.
      const row = head.children.length === 4 ? head : (head.children[0] as typeof head);
      return (row.children as (typeof head)[]).map((column) => {
        const style = Object.assign({}, ...[column.props.style].flat(Infinity).filter(Boolean));
        return style.width ?? "flex";
      });
    };
    const heads = [
      "tool.c1",
      "work.group:c2",
      "input.c3.head",
      "task-snapshot.c4.head",
      "agent.agent-scout",
    ];
    for (const id of heads)
      expect(columns(id)).toEqual([ICON_COLUMN, "flex", STATUS_GLYPH_SIZE, CARET_COLUMN]);
    // T3's row: 32 px tall, 6 px between columns, the label 32 px in.
    expect(screen.getByTestId("tool.c1")).toHaveStyle({ minHeight: 32, gap: 6 });
    expect(LABEL_INSET).toBe(32);
  });
});

describe("a sub-agent card speaks its state on both RowHead branches", () => {
  const finished = { ...AGENTS[1]!, id: "a-said" };
  // Timeline rows keep only an identity; the card reads the agent from the live roster.
  const roster = [...AGENTS, finished];

  it("without a thread to open: one element, the state in its label", async () => {
    await render(
      <Providers environment={{ ...ENVIRONMENT, agents: roster }}>
        <SubagentCard agent={finished} notification={{ status: "failed", createdMs: 0 }} compact />
      </Providers>,
    );
    const row = screen.getByTestId("agent.a-said");
    expect(row.props.accessibilityRole).toBeUndefined();
    expect(row.props.accessibilityHint).toBeUndefined();
    expect(row.props.accessibilityLabel).toMatch(/^Map the timeline code\. Failed/);
  });

  it("with a thread to open: a button named for it, the state in its hint", async () => {
    const openAgent = jest.fn();
    await render(
      <Providers environment={{ ...ENVIRONMENT, agents: roster, openAgent }}>
        <SubagentCard agent={finished} notification={{ status: "failed", createdMs: 0 }} compact />
      </Providers>,
    );
    const row = screen.getByTestId("agent.a-said");
    expect(row.props.accessibilityLabel).toBe("Open Map the timeline code");
    expect(row.props.accessibilityHint).toMatch(/^Failed/);
  });

  it("names an agent no longer in the live roster by its id, its state unknown", async () => {
    await draw(<SubagentCard agent={{ ...finished, id: "gone" }} />);
    const row = screen.getByTestId("agent.gone");
    expect(row.props.accessibilityLabel).toMatch(/^gone\. /);
    expect(row.props.accessibilityLabel).not.toMatch(/Map the timeline code/);
  });
});
