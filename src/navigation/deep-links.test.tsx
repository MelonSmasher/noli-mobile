import type { ThreadItem, ThreadSummary, TimelineItem } from "@melonsmasher/noli-contracts";
import {
  createPathConfigForStaticNavigation,
  NavigationContainer,
  type NavigationState,
  type PartialState,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, render, screen } from "@testing-library/react-native";
import type * as React from "react";
import type * as ReactNative from "react-native";

import type { StatusSnapshot } from "../../modules/noli-runtime";
import { createFacadeClient } from "../../modules/noli-runtime/src/client";
import { AppData } from "../data";
import { AppDataContext } from "../data/hooks";
import { FacadeDouble } from "../data/testing/facade-double";
import { linkedInputState } from "../features/conversation/LinkedInput";
import { item } from "../features/conversation/__fixtures__/timeline";
import { Providers } from "../features/conversation/__fixtures__/render";
import { ThreadScreen } from "../screens/ThreadScreen";
import { IDLE_LIVE, threadSummary } from "../storage/testing/fixtures";
import { ManualScheduler, settle, TestStorage } from "../storage/testing/harness";
import { getLinkedState, LINKED, MAX_LINK_LENGTH, openedByLink } from "./deep-links";
import { RootStack } from "./index";
import { LINKING } from "./linking";
import { linkGuarded } from "./LinkGuard";
import { ROUTE_MAP } from "./route-map";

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
      };
      return (
        <View testID={p.testID}>
          {p.data.map((entry, index) => (
            <View key={p.keyExtractor(entry)}>{p.renderItem({ item: entry, index })}</View>
          ))}
        </View>
      );
    }),
  };
});

const linkingConfig = {
  initialRouteName: LINKING.config.initialRouteName,
  screens: createPathConfigForStaticNavigation(RootStack, LINKING.config, true)!,
};

type State = PartialState<NavigationState>;

function leaf(state: State): { name: string; params?: object } {
  const route = state.routes[state.index ?? state.routes.length - 1]!;
  return route.state ? leaf(route.state as State) : route;
}

const open = (path: string) => leaf(getLinkedState(path, linkingConfig));

describe("link parsing", () => {
  it("uses the strict parser for the container's links", () => {
    expect(LINKING.getStateFromPath).toBe(getLinkedState);
  });

  it.each(ROUTE_MAP.filter((entry) => entry.route !== "NotFound").map((e) => [e.route, e.path]))(
    "%s opens from %j, marked as a link, with Home beneath it",
    (route, path) => {
      const state = getLinkedState(path, linkingConfig);
      expect(state.routes[0]?.name).toBe("Home");
      expect(leaf(state).name).toBe(route);
      expect(openedByLink(leaf(state).params)).toBe(true);
    },
  );

  it("carries only the thread's stable identifiers", () => {
    expect(open("thread/9f3c2a10-1b2c-4d5e-8f90-a1b2c3d4e5f6/t1").params).toEqual({
      machine: "9f3c2a10-1b2c-4d5e-8f90-a1b2c3d4e5f6",
      thread: "t1",
      [LINKED]: "1",
    });
    expect(open("thread/mac/t1?input=req-approval").params).toEqual({
      machine: "mac",
      thread: "t1",
      input: "req-approval",
      [LINKED]: "1",
    });
  });

  it.each([
    // Actions and content a link may never carry.
    ["an action query", "thread/mac/t1?approve=1"],
    ["a prefilled draft", "new/mac/draft/noli?text=rm%20-rf"],
    ["an approval decision", "approvals/mac/op1?decision=approve"],
    ["a send", "thread/mac/t1?send=hello"],
    ["a param on Home", "?machine=mac"],
    ["a param on Settings", "settings?theme=x"],
    // Malformed identifiers.
    ["an escaped slash", "thread/m%2Fx/t1"],
    ["an escaped space", "thread/mac/t%201"],
    ["a dot-segment", "thread/../t1"],
    ["a malformed input id", "thread/mac/t1?input=a%20b"],
    ["issue number zero", "tasks/mac/noli/issues/0"],
    ["a short commit", "tasks/mac/noli/ci/abc123"],
    ["an upper-case commit", `tasks/mac/noli/ci/${"A".repeat(40)}`],
    // Shapes no route has.
    ["an unknown route", "thread/mac/t1/answer"],
    ["a fragment", "thread/mac/t1#approve"],
    ["a control character", "thread/mac/t1\n"],
    ["a backslash", "thread/mac\\t1"],
    ["an overlong link", `thread/mac/${"t".repeat(MAX_LINK_LENGTH)}`],
  ])("refuses %s (%j) with Not found", (_label, path) => {
    const state = getLinkedState(path, linkingConfig);
    expect(state.routes.map((route) => route.name)).toEqual(["Home", "NotFound"]);
  });
});

describe("a linked input request", () => {
  const input = (requestId: string, state: "live" | "answered" | "expired"): TimelineItem =>
    item(`i-${requestId}-${state}`, {
      kind: "input",
      request_id: requestId,
      title: "Run it?",
      prompt: { kind: "approval", detail: "rm -rf build", tool: "bash" },
      state,
      answer: state === "answered" ? "Allow" : null,
    });

  it("is located by request id, newest first; missing only once the thread settled", () => {
    expect(linkedInputState([input("r1", "live")], "r1", false)).toEqual({ kind: "waiting" });
    expect(linkedInputState([input("r1", "live"), input("r1", "answered")], "r1", true)).toEqual({
      kind: "closed",
      state: "answered",
    });
    expect(linkedInputState([input("r1", "expired")], "r1", true)).toEqual({
      kind: "closed",
      state: "expired",
    });
    expect(linkedInputState([input("r1", "live")], "r2", false)).toEqual({ kind: "loading" });
    expect(linkedInputState([input("r1", "live")], "r2", true)).toEqual({ kind: "missing" });
  });
});

// ---- rendered: the link's target under a real data layer -------------------

class TestClock extends ManualScheduler {
  frame(callback: () => void): void {
    callback();
  }
}

const stores: TestStorage[] = [];
afterAll(() => stores.forEach((store) => store.dispose()));

async function startData() {
  const test = new TestStorage();
  stores.push(test);
  const double = new FacadeDouble();
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => ({ storage: await test.open(), discarded: null }),
    clock: new TestClock(),
    randomBytes: (count) => new Uint8Array(count).fill(7),
  });
  await data.start();
  await settle();
  return { data, double };
}

const Stack = createNativeStackNavigator();
const GuardedThread = linkGuarded(ThreadScreen);

/** Opens `path` as the container would and renders its Thread route. */
async function renderLink(data: AppData, path: string) {
  const target = leaf(getLinkedState(path, linkingConfig));
  await render(
    <AppDataContext.Provider value={data}>
      <Providers surface={false}>
        <NavigationContainer>
          <Stack.Navigator>
            <Stack.Screen
              name={target.name}
              component={(target.name === "Thread" ? GuardedThread : NotThread) as never}
              initialParams={target.params}
            />
          </Stack.Navigator>
        </NavigationContainer>
      </Providers>
    </AppDataContext.Provider>,
  );
  await act(settle);
}

function NotThread() {
  return null;
}

function snapshot(thread: ThreadSummary, items: TimelineItem[]): ThreadItem {
  return {
    type: "snapshot",
    reason: "initial",
    snapshot: { thread, items, before: null, live: IDLE_LIVE, position: 10 },
  };
}

/** Commands that change something on the machine; a link must cause none. */
const mutations = (double: FacadeDouble) =>
  double.calls.filter((call) => call.kind === "admit" || call.kind === "dispatch");

async function deliver(double: FacadeDouble, thread: ThreadSummary, items: TimelineItem[]) {
  await act(async () => {
    double.send(
      double.latest("thread", thread.id),
      "thread",
      [snapshot(thread, items), { type: "synced", position: 10 } as ThreadItem],
      10,
    );
    await settle();
  });
}

const liveInput = item("i-live", {
  kind: "input",
  request_id: "req-1",
  title: "Run rm -rf build?",
  prompt: { kind: "approval", detail: "rm -rf build", tool: "bash" },
  state: "live",
  answer: null,
});

describe("opening a thread link", () => {
  it("opens the thread on the linked machine and changes nothing", async () => {
    const { data, double } = await startData();
    await renderLink(data, "thread/mac/t1");
    await deliver(double, threadSummary("t1", 10), []);
    expect(screen.getByTestId("thread.screen")).toBeTruthy();
    expect(screen.getByTestId("composer.input")).toBeTruthy();
    expect(mutations(double)).toEqual([]);
    await data.stop();
  });

  it("explains an unknown or forgotten machine instead of picking another", async () => {
    const { data, double } = await startData();
    await renderLink(data, "thread/ghost/t1");
    expect(screen.getByTestId("thread.unavailable")).toBeTruthy();
    expect(screen.getByText("Not paired with ghost")).toBeTruthy();
    expect(screen.queryByTestId("composer.input")).toBeNull();
    expect(double.opens).toEqual([]);
    await data.stop();
  });

  it("refuses a machine that revoked this phone, before any history or control shows", async () => {
    const { data, double } = await startData();
    await act(async () => {
      double.setConnection({ state: "failed", code: "session_revoked", reason: "revoked" });
      await settle();
    });
    await renderLink(data, "thread/mac/t1?input=req-1");
    expect(screen.getByTestId("link.revoked")).toBeTruthy();
    expect(screen.getByText("Pairing revoked")).toBeTruthy();
    expect(screen.queryByTestId("thread.screen")).toBeNull();
    expect(screen.queryByTestId("composer.input")).toBeNull();
    expect(mutations(double)).toEqual([]);
    await data.stop();
  });

  it("says an archived thread is read-only", async () => {
    const { data, double } = await startData();
    await renderLink(data, "thread/mac/t1");
    await deliver(double, threadSummary("t1", 10, { state: "archived" }), []);
    expect(screen.getByText("Archived")).toBeTruthy();
    expect(mutations(double)).toEqual([]);
    await data.stop();
  });

  it("points at a waiting request without answering it", async () => {
    const { data, double } = await startData();
    await renderLink(data, "thread/mac/t1?input=req-1");
    await deliver(double, threadSummary("t1", 10, { activity: "needs_input" }), [liveInput]);
    expect(screen.getByTestId("thread.linkInput.waiting")).toBeTruthy();
    expect(mutations(double)).toEqual([]);
    await data.stop();
  });

  it("says a stale request was already answered, and answers nothing", async () => {
    const { data, double } = await startData();
    await renderLink(data, "thread/mac/t1?input=req-1");
    await deliver(double, threadSummary("t1", 10), [
      {
        ...liveInput,
        body: { ...liveInput.body, state: "answered", answer: "Allow" },
      } as TimelineItem,
    ]);
    expect(screen.getByTestId("thread.linkInput.closed")).toBeTruthy();
    expect(screen.getByText("That request was already answered.")).toBeTruthy();
    expect(mutations(double)).toEqual([]);
    await data.stop();
  });

  it("says a request id the thread doesn't have is missing", async () => {
    const { data, double } = await startData();
    await renderLink(data, "thread/mac/t1?input=req-gone");
    await deliver(double, threadSummary("t1", 10), [liveInput]);
    expect(screen.getByTestId("thread.linkInput.missing")).toBeTruthy();
    expect(mutations(double)).toEqual([]);
    await data.stop();
  });
});
