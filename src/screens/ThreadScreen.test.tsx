import type {
  ForgeApprovalView,
  ThreadItem,
  ThreadSummary,
  TimelineItem,
} from "@melonsmasher/noli-contracts";
import type { ContextReference } from "@melonsmasher/noli-presentation/composer";
import { createNavigationContainerRef, NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type * as React from "react";
import type * as ReactNative from "react-native";
import { useState } from "react";
import { Pressable, Text } from "react-native";

import type { StatusSnapshot } from "../../modules/noli-runtime";
import { createFacadeClient } from "../../modules/noli-runtime/src/client";
import { AppData } from "../data";
import { AppDataContext } from "../data/hooks";
import type { Clock } from "../data/observable";
import { FacadeDouble } from "../data/testing/facade-double";
import { useComposerInsert } from "../features/composer";
import { INSERT_DEADLINE_MS, INSERT_UNREACHABLE } from "../features/composer/useComposerPort";
import { forgeView, item } from "../features/conversation/__fixtures__/timeline";
import { Providers } from "../features/conversation/__fixtures__/render";
import { IDLE_LIVE, threadSummary } from "../storage/testing/fixtures";
import { ManualScheduler, settle, TestStorage } from "../storage/testing/harness";
import { ThreadScreen } from "./ThreadScreen";

/*
 * The real thread route: ThreadScreen with the conversation feed and the
 * docked composer over AppData on SQLite (facade double for the native
 * module), inside a native-stack navigator.
 */

// LegendList mounts rows only after native measurement; render every row.
jest.mock("@legendapp/list/keyboard", () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual<typeof React>("react");
  const { View } = jest.requireActual<typeof ReactNative>("react-native");
  return {
    KeyboardAwareLegendList: forwardRef(function MockList(props: never, ref) {
      useImperativeHandle(ref, () => ({ scrollToEnd: jest.fn(), scrollToIndex: jest.fn() }));
      const p = props as {
        data: readonly unknown[];
        keyExtractor: (item: unknown) => string;
        renderItem: (info: { item: unknown; index: number }) => React.ReactElement;
        testID?: string;
        keyboardOffset?: number;
      };
      return (
        <View testID={p.testID} accessibilityHint={`keyboardOffset:${p.keyboardOffset ?? 0}`}>
          {p.data.map((entry, index) => (
            <View key={p.keyExtractor(entry)}>{p.renderItem({ item: entry, index })}</View>
          ))}
        </View>
      );
    }),
  };
});

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

const stores: TestStorage[] = [];
afterAll(() => stores.forEach((store) => store.dispose()));

async function startData(): Promise<{ data: AppData; double: FacadeDouble; clock: TestClock }> {
  const test = new TestStorage();
  stores.push(test);
  const double = new FacadeDouble();
  const clock = new TestClock();
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => ({ storage: await test.open(), discarded: null }),
    clock,
    randomBytes: (count) => new Uint8Array(count).fill(7),
  });
  await data.start();
  await settle();
  return { data, double, clock };
}

const Stack = createNativeStackNavigator();

const TERMINAL: ContextReference = {
  version: 1,
  kind: "terminal",
  label: "Terminal output",
  mode: "captured",
  text: "$ bun test\n12 passed",
  source: { machineId: "mac", threadId: "t1" },
};

/**
 * Another feature's screen (the terminal) inserting context into the thread's
 * draft: back to the thread once it is in, otherwise the error stays here.
 */
function TerminalScreen({
  onDone,
  clock,
}: {
  readonly onDone: () => void;
  readonly clock?: Clock;
}) {
  const insert = useComposerInsert("mac", "t1", null, clock);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Pressable
        testID="terminal.attach"
        onPress={() => {
          setError(null);
          insert(TERMINAL).then(onDone, (failure: Error) => setError(failure.message));
        }}
      >
        <Text>Attach selected output</Text>
      </Pressable>
      {error ? <Text>{error}</Text> : null}
    </>
  );
}

async function renderThread(data: AppData, clock?: Clock) {
  const ref = createNavigationContainerRef<Record<string, object | undefined>>();
  await render(
    <AppDataContext.Provider value={data}>
      <Providers surface={false}>
        <NavigationContainer ref={ref}>
          <Stack.Navigator>
            <Stack.Screen
              name="Thread"
              component={ThreadScreen as never}
              initialParams={{ machine: "mac", thread: "t1" }}
            />
            <Stack.Screen name="Terminal">
              {() => <TerminalScreen onDone={() => ref.goBack()} clock={clock} />}
            </Stack.Screen>
          </Stack.Navigator>
        </NavigationContainer>
      </Providers>
    </AppDataContext.Provider>,
  );
  await act(settle);
  return ref;
}

function threadSnapshot(thread: ThreadSummary, items: TimelineItem[]): ThreadItem {
  return {
    type: "snapshot",
    reason: "initial",
    snapshot: { thread, items, before: null, live: IDLE_LIVE, position: 10 },
  };
}

/** A forge approval of thread t1 still waiting for a decision. */
function pendingApproval(): ForgeApprovalView {
  const view = forgeView("pending");
  const subject = { kind: "thread", thread_id: "t1" } as const;
  return {
    ...view,
    operation: { ...view.operation, identity: { ...view.operation.identity, subject } },
    approval: {
      ...view.approval,
      binding: {
        ...view.approval.binding,
        owner: { ...view.approval.binding.owner, subject },
        expires_ms: Date.now() + 10 * 60_000,
      },
    },
  };
}

describe("thread route with its composer", () => {
  it("mounts the composer below the feed, lifting the feed by the keyboard less the safe area", async () => {
    const { data, double } = await startData();
    await renderThread(data);
    const prompt = item("p1", {
      kind: "prompt",
      delivery: "prompt",
      state: "sent",
      text: "Hi",
      images: [],
    });
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot(threadSummary("t1", 10), [prompt])],
        10,
      );
      await settle();
    });
    expect(screen.getByText("Hi")).toBeTruthy();
    expect(screen.getByTestId("composer.input")).toBeTruthy();
    // The composer rides the keyboard less its bottom safe-area padding (34 pt on the test device).
    expect(screen.getByTestId("conversation.list").props.accessibilityHint).toBe(
      "keyboardOffset:34",
    );
    await data.stop();
  });

  it("shows a context chip inserted from another screen in the thread's editor", async () => {
    const { data, double } = await startData();
    const ref = await renderThread(data);
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot(threadSummary("t1", 10), [])],
        10,
      );
      await settle();
    });
    await act(async () => {
      ref.navigate("Terminal");
      await settle();
    });
    await fireEvent.press(screen.getByTestId("terminal.attach"));
    await act(settle);
    expect(screen.getByLabelText("Terminal context: Terminal output")).toBeTruthy();
    await data.stop();
  });

  it("shows a pending forge approval's decision controls in the dock", async () => {
    const { data, double } = await startData();
    await renderThread(data);
    const approval = item("i1", {
      kind: "input",
      request_id: "forge-approval:op-7f3a",
      title: "Approve forge change",
      prompt: { kind: "forge_approval", approval: pendingApproval() },
      state: "live",
      answer: null,
    } as never);
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot({ ...threadSummary("t1", 10), activity: "needs_input" }, [approval])],
        10,
      );
      await settle();
    });
    expect(screen.getByTestId("composer.dock.input")).toBeTruthy();
    expect(screen.getByTestId("composer.dock.forge.approve")).toBeTruthy();
    // Deny in the card, and the dock header's deny shortcut.
    expect(screen.getAllByLabelText("Deny operation")).toHaveLength(2);
    await data.stop();
  });

  it("still applies editor_text after the thread was covered past the idle period", async () => {
    const { data, double, clock } = await startData();
    const ref = await renderThread(data);
    const first = double.latest("thread", "t1");
    await act(async () => {
      double.send(first, "thread", [threadSnapshot(threadSummary("t1", 10), [])], 10);
      await settle();
    });
    await act(async () => {
      ref.navigate("Terminal");
      await settle();
    });
    // Covered for longer than the idle cache keeps a released stream.
    await act(() => clock.advance(5 * 60 * 1000 + 1));
    expect(data.existingSlot("mac", "thread/t1")).toBeNull();
    await act(async () => {
      ref.goBack();
      await settle();
    });
    const second = double.latest("thread", "t1");
    expect(second).not.toBe(first);
    await act(async () => {
      double.send(
        second,
        "thread",
        [
          threadSnapshot(threadSummary("t1", 11), []),
          { type: "live", event: { event: "editor_text", text: "from OMP" } },
        ],
        11,
      );
      await settle();
    });
    expect(screen.getByTestId("composer.input").props.value).toBe("from OMP");
    await data.stop();
  });

  it("inserts into the bound draft of an offline thread whose slot expired", async () => {
    const { data, double, clock } = await startData();
    const ref = await renderThread(data);
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot(threadSummary("t1", 10), [])],
        10,
      );
      await settle();
    });
    expect(threadSummary("t1", 10).binding_id).toBe("binding-1");
    await act(async () => {
      ref.navigate("Terminal");
      await settle();
    });
    await act(() => clock.advance(5 * 60 * 1000 + 1));
    expect(data.existingSlot("mac", "thread/t1")).toBeNull();
    // The machine drops off: the thread's binding is only in the cache now.
    const connected = double.machinesJson.bind(double);
    double.machinesJson = () => {
      const snapshot = JSON.parse(connected()) as { machines: { state: unknown }[] };
      for (const machine of snapshot.machines)
        machine.state = { state: "connecting", attempt: "1", stage: "mesh" };
      return JSON.stringify(snapshot);
    };
    await act(async () => {
      double.changeServer(double.serverId);
      await settle();
    });
    expect(data.servers.peek().find((server) => server.machineId === "mac")?.connection.state).toBe(
      "connecting",
    );
    await fireEvent.press(screen.getByTestId("terminal.attach"));
    await act(settle);
    expect(screen.getByTestId("composer.input")).toBeTruthy();
    expect(screen.getByLabelText("Terminal context: Terminal output")).toBeTruthy();
    const key = (bindingId: string | null) =>
      ({ kind: "thread", threadId: "t1", bindingId, childId: null }) as const;
    expect(data.draft("mac", key("binding-1")).state.peek()?.text).toContain("[Terminal output](");
    expect(data.draft("mac", key(null)).state.peek()?.text ?? "").toBe("");
    await data.stop();
  });

  it("keeps the inserting screen open with the error when the conversation is unreachable", async () => {
    const { data, double, clock } = await startData();
    const ref = await renderThread(data, clock);
    await act(async () => {
      ref.navigate("Terminal");
      await settle();
    });
    // The thread never answered; now its stream doesn't open at all.
    double.native.openStream = () => new Promise<string>(() => undefined);
    await fireEvent.press(screen.getByTestId("terminal.attach"));
    await act(settle);
    expect(screen.queryByText(INSERT_UNREACHABLE)).toBeNull();
    await act(() => clock.advance(INSERT_DEADLINE_MS));
    expect(screen.getByText(INSERT_UNREACHABLE)).toBeTruthy();
    expect(ref.getCurrentRoute()?.name).toBe("Terminal");
    await data.stop();
  });

  // The floating find button left the timeline with the turn controls.
  it("opens find from the header menu", async () => {
    const { data, double } = await startData();
    await renderThread(data);
    const prompt = item("p1", {
      kind: "prompt",
      delivery: "prompt",
      state: "sent",
      text: "Hi",
      images: [],
    });
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot(threadSummary("t1", 10), [prompt])],
        10,
      );
      await settle();
    });
    expect(screen.queryByTestId("conversation.find.field")).toBeNull();
    const menu = await screen.findByTestId("thread.more");
    await act(() =>
      (menu.props.onPressAction as (event: unknown) => void)({ nativeEvent: { event: "find" } }),
    );
    await fireEvent.changeText(screen.getByTestId("conversation.find.field"), "Hi");
    expect(screen.getByTestId("conversation.find.count")).toHaveTextContent("1 of 1");
    await fireEvent.press(screen.getByLabelText("Close find"));
    expect(screen.queryByTestId("conversation.find.field")).toBeNull();
    await data.stop();
  });

  // A drag down the timeline takes the keyboard once the finger reaches the composer.
  it("ties the composer's editor and height to the timeline's keyboard drag", async () => {
    const { data, double } = await startData();
    await renderThread(data);
    const prompt = item("p1", {
      kind: "prompt",
      delivery: "prompt",
      state: "sent",
      text: "Hi",
      images: [],
    });
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot(threadSummary("t1", 10), [prompt])],
        10,
      );
      await settle();
    });
    await fireEvent(screen.getByTestId("composer"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 393, height: 150 } },
    });
    const area = screen.getByTestId("conversation.keyboard-drag");
    expect(area.props.textInputNativeID).toBe(screen.getByTestId("composer.input").props.nativeID);
    expect(area.props.textInputNativeID).toMatch(/^composer\.input\./);
    // 150 pt of composer, 34 pt of it (the bottom safe area) behind the keyboard.
    expect(area.props.offset).toBe(116);
    await data.stop();
  });
});
