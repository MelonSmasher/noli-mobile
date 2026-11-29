import type { TimelineItem } from "@melonsmasher/noli-contracts";
import {
  conversationRows,
  summarizeWorkGroup,
  workEntryLabel,
} from "@melonsmasher/noli-presentation/timeline";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { Linking } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import * as Clipboard from "expo-clipboard";

import {
  assistant,
  draft,
  fixtureInput,
  item,
  longItems,
  RUNNING_EDIT,
} from "./__fixtures__/timeline";
import { ENVIRONMENT, Providers } from "./__fixtures__/render";
import { ConversationFeed, type ConversationFeedProps } from "./ConversationFeed";
import { EDIT_PREVIEW_GRACE_MS } from "./feed/edit-preview";
import { DRAFT_COMMIT_MS } from "./feed/throttle";
import { syntheticItems } from "./stress/synthetic";

/** What the list mock last received, how often it rendered, and its imperative handle. */
const mockList: {
  props: Record<string, unknown> & { data: readonly { id: string }[] };
  renders: number;
  /** How often the list mounted: a new mount scrolls to its end again. */
  mounts: number;
  atEnd: boolean;
  scrollToEnd: jest.Mock;
  scrollToIndex: jest.Mock;
} = {
  props: { data: [] },
  renders: 0,
  mounts: 0,
  atEnd: true,
  scrollToEnd: jest.fn(),
  scrollToIndex: jest.fn(),
};

// LegendList mounts rows only after native measurement, which the test
// renderer never performs: the mock mockRenders every row and records its props,
// so assertions are about what the feed asks of the list.
jest.mock("@legendapp/list/keyboard", () => {
  const { forwardRef, useEffect, useImperativeHandle } =
    jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    KeyboardAwareLegendList: forwardRef(function MockList(props: never, ref) {
      const p = props as {
        data: readonly { id: string }[];
        keyExtractor: (item: unknown) => string;
        renderItem: (info: { item: unknown; index: number }) => ReactElement;
        ListHeaderComponent?: ReactElement | null;
        testID?: string;
      };
      // The mock records what the feed passed and how often it rendered; it is
      // test instrumentation, not render state.
      /* eslint-disable react-hooks/immutability */
      mockList.props = p as never;
      mockList.renders += 1;
      /* eslint-enable react-hooks/immutability */
      useEffect(() => {
        mockList.mounts += 1;
      }, []);
      useImperativeHandle(ref, () => ({
        getState: () => ({
          isAtEnd: mockList.atEnd,
          indexByKey: (key: string) => p.data.findIndex((entry) => entry.id === key),
        }),
        scrollToEnd: mockList.scrollToEnd,
        scrollToIndex: mockList.scrollToIndex,
      }));
      return (
        <View testID={p.testID}>
          {p.ListHeaderComponent}
          {p.data.map((entry, index) => (
            <View key={p.keyExtractor(entry)}>{p.renderItem({ item: entry, index })}</View>
          ))}
        </View>
      );
    }),
  };
});

/** Entry ids each memoized FeedRow rendered, in order. */
const mockRowRenders: string[] = [];
jest.mock("./rows/FeedRow", () => {
  const actual = jest.requireActual<typeof import("./rows/FeedRow")>("./rows/FeedRow");
  const { memo } = jest.requireActual<typeof import("react")>("react");
  const inner = (actual.FeedRow as unknown as { type: (props: unknown) => ReactElement }).type;
  return {
    ...actual,
    FeedRow: memo(function CountedFeedRow(props: { entry: { id: string } }) {
      mockRowRenders.push(props.entry.id);
      return inner(props);
    }),
  };
});

const mockRenders: string[] = [];
jest.mock("./rows/TimelineItemView", () => {
  const actual =
    jest.requireActual<typeof import("./rows/TimelineItemView")>("./rows/TimelineItemView");
  const { memo } = jest.requireActual<typeof import("react")>("react");
  const inner = (actual.TimelineItemView as unknown as { type: (props: unknown) => ReactElement })
    .type;
  return {
    ...actual,
    TimelineItemView: memo(function CountedTimelineItemView(props: { item: TimelineItem }) {
      mockRenders.push(props.item.id);
      return inner(props);
    }),
  };
});

const HISTORY: ConversationFeedProps["history"] = {
  hasEarlier: false,
  loadingEarlier: false,
  loadEarlier: async () => undefined,
};

function Feed({
  environment = ENVIRONMENT,
  history = HISTORY,
  ...rest
}: Omit<ConversationFeedProps, "environment" | "history"> &
  Partial<Pick<ConversationFeedProps, "environment" | "history">>) {
  return (
    <Providers environment={environment} surface={false}>
      <ConversationFeed environment={environment} history={history} {...rest} />
    </Providers>
  );
}

/** Completed turns fold into "Worked for …"; open them all to see every row. */
async function openFolds() {
  for (const fold of screen.queryAllByTestId(/^fold\./)) await fireEvent.press(fold);
}

/** Work groups are closed by default (T3); open each to see its entries. */
async function openGroups() {
  for (const header of screen.queryAllByTestId(/^work\./))
    if (header.props.accessibilityState?.expanded === false) await fireEvent.press(header);
}

beforeEach(() => {
  mockRenders.length = 0;
  mockRowRenders.length = 0;
  mockList.renders = 0;
  mockList.atEnd = true;
  mockList.scrollToEnd.mockClear();
  mockList.scrollToIndex.mockClear();
});

describe("ConversationFeed", () => {
  it("renders every element of a conversation", async () => {
    await render(
      <Feed
        input={fixtureInput({ runningTools: [RUNNING_EDIT], drafts: [draft("Streaming **now**")] })}
      />,
    );
    await openFolds();
    await openGroups();
    for (const text of [
      "Render the ",
      "Plan",
      "quoted note",
      "Also keep the cursor.",
      "Injected from the queue.",
      "Context compacted from 182k tokens",
      "label ‘bug’",
      "Pick a theme",
      "Evergruv",
      "Run rm -rf build?",
      "Continue?",
      "report.pdf",
      "Stopped halfway.",
      "Noli can't show this item yet: ",
      "hologram",
      "scout",
      "Receiving the proposed edit. It isn't applied yet.",
    ])
      expect(screen.getAllByText(text, { exact: false }).length).toBeGreaterThan(0);
    // States are the trailing glyphs' words now, not text in the row.
    for (const label of [
      "Sending",
      "Couldn't send",
      "Dismissed without an answer",
      "Expired without an answer",
      "Waiting for your answer",
    ])
      expect(screen.getAllByRole("image", { name: label }).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^Run interrupted/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("draft.msg-live.cursor")).toBeOnTheScreen();
    expect(screen.getByTestId("error.p4")).toBeOnTheScreen();
    expect(screen.getByTestId("error.e2")).toBeOnTheScreen();
    expect(screen.getByTestId("task-snapshot.s1")).toBeOnTheScreen();
    expect(screen.getByTestId("attachment.att-1")).toBeOnTheScreen();
  });

  it("hands the list stable keys, item types, a seeded size and end alignment", async () => {
    await render(<Feed input={fixtureInput()} />);
    const props = mockList.props as unknown as {
      keyExtractor: (entry: { id: string }) => string;
      getItemType: (entry: unknown) => string;
      estimatedItemSize: number;
      drawDistance: number;
      initialScrollAtEnd: boolean;
      alignItemsAtEnd: boolean;
      keyboardLiftBehavior: string;
      maintainScrollAtEnd: unknown;
    };
    const ids = mockList.props.data.map((entry) => props.keyExtractor(entry));
    expect(new Set(ids).size).toBe(ids.length);
    expect(props.getItemType(mockList.props.data[0])).toBe("message:prompt");
    expect(props.estimatedItemSize).toBeGreaterThan(24);
    expect(props.drawDistance).toBe(500);
    expect(props.initialScrollAtEnd).toBe(true);
    expect(props.alignItemsAtEnd).toBe(true);
    expect(props.keyboardLiftBehavior).toBe("whenAtEnd");
    expect(props.maintainScrollAtEnd).toEqual({
      animated: false,
      on: { dataChange: true, itemLayout: true, layout: true },
    });
  });

  it("does not re-render settled messages, or the list, while a reply streams", async () => {
    jest.useFakeTimers();
    try {
      const base = fixtureInput();
      const view = await render(<Feed input={{ ...base, drafts: [draft("Hel")] }} />);
      expect(mockRenders.length).toBeGreaterThan(15);
      mockRenders.length = 0;
      mockRowRenders.length = 0;
      const data = mockList.props.data;
      const renderItem = mockList.props.renderItem;
      const listRenders = mockList.renders;
      // Deltas faster than DRAFT_COMMIT_MS reach the rows as one update with the latest text.
      for (const text of ["Hello", "Hello, wor", "Hello, world. More"])
        await view.rerender(<Feed input={{ ...base, drafts: [draft(text)] }} />);
      // Held-back deltas reach neither the list nor any row.
      expect(mockList.props.data).toBe(data);
      expect(mockList.props.renderItem).toBe(renderItem);
      expect(mockList.renders).toBe(listRenders);
      expect(mockRowRenders).toEqual([]);
      await act(async () => jest.advanceTimersByTime(DRAFT_COMMIT_MS));
      expect(mockList.props.data).not.toBe(data);
      expect(mockList.props.renderItem).toBe(renderItem);
      // The commit renders the list once and only the streaming draft's row.
      expect(mockList.renders).toBe(listRenders + 1);
      const draftRows = mockList.props.data
        .filter((entry) => entry.id.startsWith("draft:"))
        .map((entry) => entry.id);
      expect(draftRows.length).toBeGreaterThan(0);
      expect(mockRowRenders).toEqual(draftRows);
      expect(mockRenders).toEqual([]);
      expect(screen.getByText("Hello, world. More")).toBeOnTheScreen();
      // An ended draft is shown at once.
      await view.rerender(
        <Feed input={{ ...base, drafts: [draft("Hello, world. Done.", true)] }} />,
      );
      expect(screen.getByText("Hello, world. Done.")).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }
  });

  it("stops following on drag, stays put while streaming, and jump-to-latest re-pins", async () => {
    const base = fixtureInput();
    const view = await render(<Feed input={{ ...base, drafts: [draft("one")] }} />);
    expect(screen.queryByTestId("conversation.jump-latest")).toBeNull();
    mockList.atEnd = false;
    await act(async () => (mockList.props.onScrollBeginDrag as () => void)());
    expect(mockList.props.maintainScrollAtEnd).toBe(false);
    await act(async () => (mockList.props.onScroll as () => void)());
    await view.rerender(<Feed input={{ ...base, drafts: [draft("one two three")] }} />);
    expect(mockList.props.maintainScrollAtEnd).toBe(false);
    expect(mockList.scrollToEnd).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("conversation.jump-latest"));
    expect(mockList.scrollToEnd).toHaveBeenCalledWith({ animated: true });
    expect(screen.queryByTestId("conversation.jump-latest")).toBeNull();
    expect(mockList.props.maintainScrollAtEnd).not.toBe(false);
  });

  it("keeps the toggled row anchored while a disclosure settles", async () => {
    jest.useFakeTimers();
    try {
      await render(<Feed input={fixtureInput()} />);
      await openFolds();
      await act(async () => jest.advanceTimersByTime(100));
      const settles = async (toggle: string) => {
        await fireEvent.press(screen.getByTestId(toggle));
        expect(mockList.props.maintainScrollAtEnd).toBe(false);
        const position = mockList.props.maintainVisibleContentPosition as {
          shouldRestorePosition: (entry: { id: string }) => boolean;
        };
        expect(position.shouldRestorePosition({ id: "activity:a1:0" })).toBe(true);
        expect(position.shouldRestorePosition({ id: "p1" })).toBe(false);
        expect(screen.getByTestId(toggle)).toBeOnTheScreen();
        // Two quiet frames end the settle; following resumes because the list is at its end.
        await act(async () => jest.advanceTimersByTime(100));
        expect(mockList.props.maintainScrollAtEnd).not.toBe(false);
        expect(mockList.props.maintainVisibleContentPosition).toBe(false);
      };
      // Opening the first turn's work group, then its read tool, changes that work log row's height.
      await settles("work.group:a1:0");
      await settles("tool.tool:c-read");
    } finally {
      jest.useRealTimers();
    }
  });

  /** A turn with a landed edit and a running one, then the same turn once the second lands. */
  function editTurn() {
    const prompt = item("ep", {
      kind: "prompt",
      delivery: "prompt",
      state: "sent",
      text: "Edit",
    });
    const done = {
      type: "tool_call",
      call_id: "e1",
      name: "edit",
      intent: "First edit",
      arguments: { previewDiff: "-a\n+b", path: "a.ts" },
      result: { is_error: false, text: "ok" },
    } as const;
    const live = {
      type: "tool_call",
      call_id: RUNNING_EDIT.call_id,
      name: "edit",
      intent: "Second edit",
      arguments: RUNNING_EDIT.arguments as Record<string, unknown>,
    } as const;
    return {
      running: fixtureInput({
        key: "edits",
        agents: [],
        items: [prompt, item("ea", assistant([done, live]))],
        runningTools: [RUNNING_EDIT],
      }),
      finished: fixtureInput({
        key: "edits",
        agents: [],
        items: [
          prompt,
          item("ea", assistant([done, { ...live, result: { is_error: false, text: "Applied" } }])),
        ],
      }),
    };
  }

  it("streams an edit's proposed diff, then holds it open 3 s after it lands, in order", async () => {
    jest.useFakeTimers();
    try {
      const { running, finished } = editTurn();
      const view = await render(<Feed input={running} />);
      // One view: activity in the order it happened, with no grouping or order toggle.
      expect(screen.queryByLabelText("Chronological")).toBeNull();
      expect(screen.queryByLabelText("Activity order")).toBeNull();
      // The two edits are one work group, closed by default (T3); open, its entries show.
      const group = screen.getByTestId("work.group:tool:e1");
      expect(group.props.accessibilityState).toEqual(expect.objectContaining({ expanded: false }));
      expect(screen.queryByTestId("tool.tool:e1")).toBeNull();
      await fireEvent.press(group);
      expect(
        screen.getByText("Receiving the proposed edit. It isn't applied yet."),
      ).toBeOnTheScreen();
      expect(
        within(screen.getByTestId(`tool.tool:${RUNNING_EDIT.call_id}.body`)).getByText(
          "src/live.ts",
        ),
      ).toBeOnTheScreen();
      const order = screen
        .getAllByTestId(/^tool\.tool:[^.]+$/)
        .map((node) => node.props.testID as string);
      expect(order.indexOf("tool.tool:e1")).toBeLessThan(
        order.indexOf(`tool.tool:${RUNNING_EDIT.call_id}`),
      );
      await view.rerender(<Feed input={finished} />);
      expect(screen.queryByText("Receiving the proposed edit. It isn't applied yet.")).toBeNull();
      expect(screen.getByTestId(`tool.tool:${RUNNING_EDIT.call_id}.body`)).toBeOnTheScreen();
      await act(async () => jest.advanceTimersByTime(EDIT_PREVIEW_GRACE_MS - 100));
      expect(screen.getByTestId(`tool.tool:${RUNNING_EDIT.call_id}.body`)).toBeOnTheScreen();
      await act(async () => jest.advanceTimersByTime(100));
      expect(screen.queryByTestId(`tool.tool:${RUNNING_EDIT.call_id}.body`)).toBeNull();
      // Each edit stays its own row in the open group, in order, with no "Edits N" group.
      expect(screen.getByTestId("tool.tool:e1")).toBeOnTheScreen();
      expect(screen.getByTestId(`tool.tool:${RUNNING_EDIT.call_id}`)).toBeOnTheScreen();
      expect(screen.queryByTestId(/^group\./)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("opens links only when tapped, and never inert ones", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await render(<Feed input={fixtureInput()} />);
    await openFolds();
    expect(open).not.toHaveBeenCalled();
    const links = screen.getAllByRole("link");
    for (const link of links) await fireEvent.press(link);
    const opened = open.mock.calls.map(([url]) => url);
    expect(opened).toContain("https://example.com/docs");
    for (const url of opened) expect(url).toMatch(/^(?:https:|mailto:)/);
    expect(screen.getByText("click")).toBeOnTheScreen();
    expect(screen.queryByText(/javascript:/)).toBeNull();
    expect(screen.getByText("[image: remote]")).toBeOnTheScreen();
    open.mockRestore();
  });

  it("loads earlier history from the header", async () => {
    const loadEarlier = jest.fn(async () => undefined);
    await render(
      <Feed
        input={fixtureInput()}
        history={{ hasEarlier: true, loadingEarlier: false, loadEarlier }}
      />,
    );
    const control = screen.getByTestId("conversation.load-earlier");
    // T3's control: a 12 px muted label between hairlines, not an accent link.
    expect(within(control).getByText("Load earlier messages")).toHaveStyle({ fontSize: 12 });
    await fireEvent.press(control);
    expect(loadEarlier).toHaveBeenCalledTimes(1);
    expect(mockList.props.maintainScrollAtEnd).toBe(false);
  });

  it("gives each finished turn's final answer Copy and its time, copying the whole reply", async () => {
    const items = [
      item("q1", { kind: "prompt", delivery: "prompt", state: "sent", text: "Explain." }),
      item("r1", assistant([{ type: "text", text: "Thinking aloud first." }])),
      item(
        "r2",
        assistant([
          { type: "text", text: "Part one." },
          { type: "text", text: "Part two." },
        ]),
      ),
      item("t1", { kind: "turn_ended", end: "completed", retryable: false, error: null }),
      item("q2", { kind: "prompt", delivery: "prompt", state: "sent", text: "And now?" }),
      item("r3", assistant([{ type: "text", text: "Still going." }])),
    ];
    await render(<Feed input={fixtureInput({ items, agents: [] })} />);
    await openFolds();
    const copies = screen.getAllByLabelText("Copy reply");
    // Only the finished turn's last answer: not its commentary, nor the running turn's reply.
    expect(copies).toHaveLength(1);
    expect(screen.getByTestId("answer.r2.meta")).toBeOnTheScreen();
    expect(screen.queryByTestId("answer.r1.meta")).toBeNull();
    expect(screen.queryByTestId("answer.r3.meta")).toBeNull();
    await fireEvent.press(copies[0]!);
    await waitFor(() =>
      expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith("Part one.\n\nPart two."),
    );
  });

  it("finds text across loaded rows and reveals the match", async () => {
    jest.useFakeTimers();
    try {
      await render(<Feed input={fixtureInput()} findOpen />);
      await fireEvent.changeText(screen.getByTestId("conversation.find.field"), "cursor");
      expect(screen.getByTestId("conversation.find.count")).toHaveTextContent("1 of 1");
      await fireEvent.press(screen.getByLabelText("Next match"));
      await act(async () => jest.advanceTimersByTime(50));
      expect(mockList.scrollToIndex).toHaveBeenCalledWith(
        expect.objectContaining({
          index: mockList.props.data.findIndex((entry) => entry.id === "p2"),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("reveals a match in a folded turn's first row, which the closed fold replaces", async () => {
    jest.useFakeTimers();
    try {
      // A failed read opens the finished turn, so it is the fold's anchor.
      const failed = {
        type: "tool_call",
        call_id: "fr1",
        name: "read",
        intent: "Reading the vanished manifest",
        arguments: { path: "vanished-manifest.ts" },
        result: { is_error: true, text: "ENOENT" },
      } as const;
      const items: TimelineItem[] = [
        item("fp", { kind: "prompt", delivery: "prompt", state: "sent", text: "Check it" }),
        item("fa", assistant([failed])),
        item("ff", assistant([{ type: "text", text: "Done." }])),
        item("fe", { kind: "turn_ended", end: "completed", error: null, retryable: false }),
      ];
      await render(
        <Feed input={fixtureInput({ key: "folded-anchor", agents: [], items })} findOpen />,
      );
      const anchor = "activity:tool:fr1";
      // Closed, the fold header stands in for the anchor row.
      expect(mockList.props.data.some((entry) => entry.id === anchor)).toBe(false);
      await fireEvent.changeText(screen.getByTestId("conversation.find.field"), "vanished");
      expect(screen.getByTestId("conversation.find.count")).toHaveTextContent("1 of 1");
      await fireEvent.press(screen.getByLabelText("Next match"));
      await act(async () => jest.advanceTimersByTime(50));
      const index = mockList.props.data.findIndex((entry) => entry.id === anchor);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(mockList.scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index }));
    } finally {
      jest.useRealTimers();
    }
  });

  it("finds the work log as it reads closed: its group summary (T3)", async () => {
    const { finished } = editTurn();
    await render(<Feed input={finished} findOpen />);
    const entries = conversationRows([...finished.items]).flatMap((row) =>
      row.kind === "activity" ? row.entries : [],
    );
    const { summary } = summarizeWorkGroup(entries);
    await fireEvent.changeText(screen.getByTestId("conversation.find.field"), summary);
    expect(screen.getByTestId("conversation.find.count")).toHaveTextContent("1 of 1");
  });

  it("finds every entry of the chronological work log, and reveals it in its opened group", async () => {
    jest.useFakeTimers();
    try {
      const { finished } = editTurn();
      await render(<Feed input={finished} findOpen />);
      const entries = conversationRows([...finished.items]).flatMap((row) =>
        row.kind === "activity" ? row.entries : [],
      );
      expect(entries.map((entry) => entry.id)).toEqual(["tool:e1", `tool:${RUNNING_EDIT.call_id}`]);
      const index = mockList.props.data.findIndex((entry) => entry.id === "activity:tool:e1");
      // Each entry inside the closed group is found by its own row label, the earlier
      // edit included, and revealing it opens the group with the entry in it.
      for (const entry of entries) {
        await fireEvent.changeText(
          screen.getByTestId("conversation.find.field"),
          workEntryLabel(entry),
        );
        expect(screen.getByTestId("conversation.find.count")).toHaveTextContent("1 of 1");
        await fireEvent.press(screen.getByLabelText("Next match"));
        await act(async () => jest.advanceTimersByTime(50));
        expect(screen.getByTestId("work.group:tool:e1").props.accessibilityState).toEqual(
          expect.objectContaining({ expanded: true }),
        );
        expect(screen.getByTestId(`tool.${entry.id}`)).toBeOnTheScreen();
        expect(mockList.scrollToIndex).toHaveBeenLastCalledWith(expect.objectContaining({ index }));
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it("shows the find bar while the screen holds it open, and asks the screen to close it", async () => {
    const onCloseFind = jest.fn();
    const view = await render(<Feed input={fixtureInput()} onCloseFind={onCloseFind} />);
    expect(screen.queryByTestId("conversation.find.bar")).toBeNull();
    await view.rerender(<Feed input={fixtureInput()} findOpen onCloseFind={onCloseFind} />);
    await fireEvent.changeText(screen.getByTestId("conversation.find.field"), "cursor");
    await fireEvent.press(screen.getByLabelText("Close find"));
    expect(onCloseFind).toHaveBeenCalledTimes(1);
    await view.rerender(<Feed input={fixtureInput()} onCloseFind={onCloseFind} />);
    expect(screen.queryByTestId("conversation.find.bar")).toBeNull();
    // Opened again, it starts empty.
    await view.rerender(<Feed input={fixtureInput()} findOpen onCloseFind={onCloseFind} />);
    expect(screen.getByTestId("conversation.find.field").props.value).toBe("");
  });

  it("offers branching only for live, writable history", async () => {
    const openBranch = jest.fn();
    const view = await render(
      <Feed input={fixtureInput()} environment={{ ...ENVIRONMENT, openBranch }} />,
    );
    await fireEvent.press(screen.getAllByLabelText("Branch thread from here")[0]!);
    expect(openBranch).toHaveBeenCalledWith(expect.objectContaining({ id: "p1" }));
    await view.rerender(
      <Feed input={fixtureInput()} environment={{ ...ENVIRONMENT, openBranch, readOnly: true }} />,
    );
    expect(screen.queryByLabelText("Branch thread from here")).toBeNull();
  });

  it("shows the empty state for a conversation without rows", async () => {
    await render(
      <Providers surface={false}>
        <ConversationFeed
          input={fixtureInput({ items: [], agents: [] })}
          environment={ENVIRONMENT}
          history={HISTORY}
          empty={<></>}
        />
      </Providers>,
    );
    expect(screen.queryByTestId("conversation.list")).toBeNull();
  });

  describe("putting the keyboard away", () => {
    const isVisible = KeyboardController.isVisible as jest.Mock;
    const dismiss = KeyboardController.dismiss as jest.Mock;
    const at = (t: number) => ({
      nativeEvent: { pageX: 100, pageY: 300, timestamp: t, touches: [{}] },
    });
    beforeEach(() => {
      dismiss.mockClear();
      isVisible.mockReturnValue(true);
    });
    afterEach(() => isVisible.mockReturnValue(false));

    it("on a tap on the empty timeline", async () => {
      await render(
        <Providers surface={false}>
          <ConversationFeed
            input={fixtureInput({ items: [], agents: [] })}
            environment={ENVIRONMENT}
            history={HISTORY}
            empty={<></>}
          />
        </Providers>,
      );
      const empty = screen.getByTestId("conversation.empty");
      await fireEvent(empty, "touchStart", at(0));
      await fireEvent(empty, "touchEnd", at(60));
      expect(dismiss).toHaveBeenCalledTimes(1);
    });

    it("not on the tap that stops the list's glide", async () => {
      await render(<Feed input={fixtureInput()} />);
      const list = mockList.props as unknown as Record<string, (event?: unknown) => void>;
      await act(() => {
        list.onMomentumScrollBegin!();
        list.onTouchStart!(at(0));
        list.onTouchEnd!(at(60));
      });
      expect(dismiss).not.toHaveBeenCalled();
      await act(() => {
        list.onTouchStart!(at(100));
        list.onTouchEnd!(at(160));
      });
      expect(dismiss).toHaveBeenCalledTimes(1);
    });
  });
});

/** Phone thread screen: nothing floats over the timeline but jump-to-latest. */
describe("ConversationFeed under the keyboard", () => {
  it("has no turn navigation or floating find, even away from the live end", async () => {
    await render(<Feed input={fixtureInput()} />);
    mockList.atEnd = false;
    await act(async () => (mockList.props.onScrollBeginDrag as () => void)());
    for (const testID of [
      "conversation.controls",
      "conversation.find",
      "conversation.turn.previous",
      "conversation.turn.next",
    ])
      expect(screen.queryByTestId(testID, { includeHiddenElements: true })).toBeNull();
    for (const label of ["Find in conversation", "Previous turn", "Next turn"])
      expect(screen.queryByLabelText(label, { includeHiddenElements: true })).toBeNull();
    expect(screen.getByTestId("conversation.jump-latest")).toBeTruthy();
  });

  it("lifts jump-to-latest with the keyboard as the composer is lifted", async () => {
    await render(<Feed input={fixtureInput()} keyboardOffset={34} />);
    mockList.atEnd = false;
    await act(async () => (mockList.props.onScrollBeginDrag as () => void)());
    // KeyboardStickyView with the composer's own offsets (ThreadComposer).
    const dock = screen.getByTestId("conversation.jump-latest.dock");
    expect(dock.props.offset).toEqual({ closed: 0, opened: 34 });
    expect(within(dock).getByTestId("conversation.jump-latest")).toBeTruthy();
  });

  it("lets a drag take the keyboard down from the composer's top", async () => {
    await render(
      <Feed
        input={fixtureInput()}
        keyboardDrag={{ inputNativeID: "composer.input.t", offset: 86 }}
      />,
    );
    // iOS (Jest's platform): UIKit's interactive dismissal, the keyboard extended by the composer.
    expect(mockList.props.keyboardDismissMode).toBe("interactive");
    const area = screen.getByTestId("conversation.keyboard-drag");
    expect(area.props).toMatchObject({
      offset: 86,
      textInputNativeID: "composer.input.t",
      interpolator: "ios",
    });
    expect(within(area).getByTestId("conversation.list")).toBeTruthy();
  });

  it("keeps the drag area on an empty timeline and through its first row", async () => {
    const drag = { inputNativeID: "composer.input.t", offset: 86 };
    const empty = fixtureInput({ items: [], agents: [] });
    const view = await render(<Feed input={empty} keyboardDrag={drag} empty={<></>} />);
    // The keyboard is up for the first send: a drag must take it from the composer's top already.
    const area = screen.getByTestId("conversation.keyboard-drag");
    expect(area.props).toMatchObject({ offset: 86, textInputNativeID: "composer.input.t" });
    expect(within(area).getByTestId("conversation.empty")).toBeTruthy();
    await view.rerender(<Feed input={fixtureInput()} keyboardDrag={drag} empty={<></>} />);
    const after = screen.getByTestId("conversation.keyboard-drag");
    expect(after.props).toMatchObject({ offset: 86, textInputNativeID: "composer.input.t" });
    expect(within(after).getByTestId("conversation.list")).toBeTruthy();
    expect(screen.queryByTestId("conversation.empty")).toBeNull();
  });
});

/**
 * A thread opens at its latest activity and
 * keeps following it. On desktop a re-render after open (the Git state
 * arriving) made WebKit clamp the scroll, which the timeline read as the
 * reader scrolling up. Here only a drag can stop following, so no relayout,
 * late data or keyboard lift can strand a thread away from its end.
 */
describe("ConversationFeed opening at the latest activity", () => {
  /** The list opens at its end, with no other target, and follows it live. */
  function followsLatest() {
    const props = mockList.props as unknown as {
      initialScrollAtEnd?: boolean;
      alignItemsAtEnd?: boolean;
      initialScrollIndex?: unknown;
      initialScrollOffset?: unknown;
      maintainScrollAtEnd: unknown;
    };
    expect(props.initialScrollAtEnd).toBe(true);
    expect(props.alignItemsAtEnd).toBe(true);
    expect(props.initialScrollIndex).toBeUndefined();
    expect(props.initialScrollOffset).toBeUndefined();
    expect(props.maintainScrollAtEnd).toEqual({
      animated: false,
      on: { dataChange: true, itemLayout: true, layout: true },
    });
    expect(screen.queryByTestId("conversation.jump-latest")).toBeNull();
  }

  it("opens a short thread at its end", async () => {
    await render(<Feed input={fixtureInput()} />);
    followsLatest();
  });

  it("opens a thread of 1,200 items at its newest row once its history is derived", async () => {
    const items = longItems(1200);
    await render(<Feed input={fixtureInput({ items, agents: [] })} />);
    // Derivation spans frames: the list mounts empty, aimed at its end, and
    // LegendList retargets that end when the rows arrive, without a remount.
    expect(screen.getByText("Preparing conversation history…")).toBeOnTheScreen();
    followsLatest();
    const mounts = mockList.mounts;
    await waitFor(() => expect(mockList.props.data.length).toBeGreaterThan(0));
    expect(mockList.mounts).toBe(mounts);
    followsLatest();
    expect(mockList.props.data.at(-1)?.id).toContain(items.at(-1)!.id);
    expect(mockList.scrollToEnd).not.toHaveBeenCalled();
    expect(mockList.scrollToIndex).not.toHaveBeenCalled();
  });

  it("opens a folded thread at its end, with its finished turns folded", async () => {
    const items = syntheticItems(1000);
    await render(
      <Feed input={{ key: "stress", items, runningTools: [], drafts: [], agents: [] }} />,
    );
    await waitFor(() => expect(mockList.props.data.length).toBeGreaterThan(0));
    followsLatest();
    expect(screen.queryAllByTestId(/^fold\./).length).toBeGreaterThan(100);
    expect(mockList.props.data.length).toBeLessThan(items.length);
  });

  it("keeps following through relayouts, clamps and late data that are not the reader's", async () => {
    const base = fixtureInput();
    const view = await render(<Feed input={base} />);
    // A relayout leaves the offset short of the end (the desktop bug's cause).
    mockList.atEnd = false;
    await act(async () => (mockList.props.onItemSizeChanged as () => void)());
    await act(async () => (mockList.props.onScroll as () => void)());
    // The rest of the thread arrives after the rows: a live draft, new items.
    await view.rerender(
      <Feed input={{ ...base, drafts: [draft("Working", true)], items: [...base.items] }} />,
    );
    followsLatest();
  });

  it("opens at the end again when its key gains a binding after cached rows", async () => {
    const base = fixtureInput({ key: "machine/thread-1/" });
    const view = await render(<Feed input={base} />);
    const mounts = mockList.mounts;
    await view.rerender(<Feed input={{ ...base, key: "machine/thread-1/binding-1" }} />);
    expect(mockList.mounts).toBe(mounts + 1);
    followsLatest();
  });

  it("opens the next thread at its end after the reader left the end of the last", async () => {
    const view = await render(<Feed input={fixtureInput()} />);
    mockList.atEnd = false;
    await act(async () => (mockList.props.onScrollBeginDrag as () => void)());
    await act(async () => (mockList.props.onMomentumScrollEnd as () => void)());
    expect(mockList.props.maintainScrollAtEnd).toBe(false);
    const mounts = mockList.mounts;
    await view.rerender(<Feed input={fixtureInput({ key: "machine/thread-2" })} />);
    expect(mockList.mounts).toBe(mounts + 1);
    followsLatest();
  });

  it("opens a new thread's first rows at the end, after its empty state", async () => {
    const view = await render(
      <Feed input={fixtureInput({ key: "machine/new", items: [], agents: [] })} />,
    );
    expect(screen.queryByTestId("conversation.list")).toBeNull();
    await view.rerender(<Feed input={fixtureInput({ key: "machine/new" })} />);
    followsLatest();
  });

  it("opens at the end with a keyboard offset, and a scroll short of the end keeps following", async () => {
    await render(<Feed input={fixtureInput()} keyboardOffset={34} />);
    followsLatest();
    expect(mockList.props.keyboardLiftBehavior).toBe("whenAtEnd");
    mockList.atEnd = false;
    await act(async () => (mockList.props.onScroll as () => void)());
    followsLatest();
  });
});
