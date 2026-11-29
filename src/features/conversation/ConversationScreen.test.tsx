import {
  contextReferenceSource,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";
import { createNavigationContainerRef, NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { Text } from "react-native";

import type { AppData } from "../../data";
import { AppDataContext } from "../../data/hooks";
import { threadSummary } from "../../storage/testing/fixtures";
import { settle } from "../../storage/testing/harness";
import { assistant, item } from "./__fixtures__/timeline";
import { prompt, startData, threadItems as ITEMS, threadSnapshot } from "./__fixtures__/live-data";
import { Providers } from "./__fixtures__/render";
import { ThreadScreen } from "../../screens/ThreadScreen";
import { ConversationScreen } from "./ConversationScreen";

// LegendList mounts rows only after native measurement; render every row.
jest.mock("@legendapp/list/keyboard", () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    KeyboardAwareLegendList: forwardRef(function MockList(props: never, ref) {
      useImperativeHandle(ref, () => ({ scrollToEnd: jest.fn(), scrollToIndex: jest.fn() }));
      const p = props as {
        data: readonly unknown[];
        keyExtractor: (item: unknown) => string;
        renderItem: (info: { item: unknown; index: number }) => ReactElement;
        ListHeaderComponent?: ReactElement | null;
        testID?: string;
      };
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

const Stack = createNativeStackNavigator();

async function renderScreen(
  data: AppData,
  slots: { notices?: ReactElement; composer?: ReactElement },
) {
  await render(
    <AppDataContext.Provider value={data}>
      <Providers surface={false}>
        <NavigationContainer>
          <Stack.Navigator>
            <Stack.Screen name="Thread">
              {() => <ConversationScreen machineId="mac" threadId="t1" {...slots} />}
            </Stack.Screen>
          </Stack.Navigator>
        </NavigationContainer>
      </Providers>
    </AppDataContext.Provider>,
  );
  await act(settle);
}

describe("ConversationScreen", () => {
  it("shows a live thread from the data layer, with its notices above the composer", async () => {
    const { data, double } = await startData();
    await renderScreen(data, {
      notices: <Text testID="slot.notice">proposal</Text>,
      composer: <Text testID="slot.composer">composer</Text>,
    });
    expect(double.opens.at(-1)).toMatchObject({ request: { stream: "thread", thread_id: "t1" } });
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot(threadSummary("t1", 10), ITEMS())],
        10,
      );
      await settle();
    });
    expect(screen.getByText("Port the timeline.")).toBeTruthy();
    expect(screen.getByText("The timeline is ported.")).toBeTruthy();
    // Live, writable history with the branch capability offers branching.
    expect(screen.getAllByLabelText("Branch thread from here").length).toBeGreaterThan(0);
    const order = screen.toJSON() as unknown;
    const ids: string[] = [];
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      const { props, children } = node as { props?: { testID?: string }; children?: unknown[] };
      if (props?.testID) ids.push(props.testID);
      (Array.isArray(node) ? node : (children ?? [])).forEach(walk);
    };
    walk(order);
    expect(ids.indexOf("conversation.feed")).toBeLessThan(ids.indexOf("slot.notice"));
    expect(ids.indexOf("slot.notice")).toBeLessThan(ids.indexOf("slot.composer"));
    await data.stop();
  });

  it("exposes no mutations on an archived thread", async () => {
    const { data, double } = await startData();
    await renderScreen(data, {});
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot(threadSummary("t1", 10, { state: "archived" }), ITEMS())],
        10,
      );
      await settle();
    });
    expect(screen.getByText("Port the timeline.")).toBeTruthy();
    expect(screen.getByText("Archived")).toBeTruthy();
    expect(screen.queryByLabelText("Branch thread from here")).toBeNull();
    await data.stop();
  });

  it("shows the not-paired state for a machine this phone has not paired", async () => {
    const { data } = await startData();
    await render(
      <AppDataContext.Provider value={data}>
        <Providers surface={false}>
          <NavigationContainer>
            <Stack.Navigator>
              <Stack.Screen name="Thread">
                {() => <ConversationScreen machineId="elsewhere" threadId="t1" />}
              </Stack.Screen>
            </Stack.Navigator>
          </NavigationContainer>
        </Providers>
      </AppDataContext.Provider>,
    );
    await act(settle);
    expect(screen.getByTestId("thread.unavailable")).toBeTruthy();
    await data.stop();
  });

  it("holds no thread or inbox subscription while another screen covers the thread", async () => {
    const { data, double } = await startData();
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
              <Stack.Screen name="Other">{() => <Text>other</Text>}</Stack.Screen>
            </Stack.Navigator>
          </NavigationContainer>
        </Providers>
      </AppDataContext.Provider>,
    );
    await act(settle);
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot(threadSummary("t1", 10), ITEMS())],
        10,
      );
      await settle();
    });
    // The header's project name reads the machine's inbox while the thread is in front.
    expect(data.existingSlot("mac", "thread/t1")?.refs).toBeGreaterThan(0);
    expect(data.existingSlot("mac", "shell")?.refs).toBe(1);
    await act(async () => {
      ref.navigate("Other");
      await settle();
    });
    expect(data.existingSlot("mac", "thread/t1")?.refs ?? 0).toBe(0);
    expect(data.existingSlot("mac", "shell")?.refs ?? 0).toBe(0);
    await act(async () => {
      ref.goBack();
      await settle();
    });
    expect(data.existingSlot("mac", "shell")?.refs).toBe(1);
    await data.stop();
  });

  describe("context references", () => {
    const LIVE: ContextReference = {
      version: 1,
      kind: "thread",
      label: "Design notes",
      mode: "live",
      text: "The captured excerpt.",
      source: { machineId: "mac", threadId: "t2", referenceId: "ref-1" },
    };

    const ACTIVE = JSON.stringify({
      command: "context.reference_status",
      result: { state: "active" },
    });

    async function showReference(
      reference: ContextReference,
      status: () => Promise<string> = async () => ACTIVE,
    ) {
      const { data, double } = await startData();
      // The double answers every call with history; this reads the reference's live access.
      const call = double.native.call;
      const calls: unknown[] = [];
      double.native.call = async (machine, json) => {
        const parsed = JSON.parse(json) as { command: { command: string } };
        if (parsed.command.command !== "context.reference_status") return call(machine, json);
        calls.push(parsed.command);
        return status();
      };
      await renderScreen(data, {});
      await act(async () => {
        double.send(
          double.latest("thread", "t1"),
          "thread",
          [
            threadSnapshot(threadSummary("t1", 10), [
              prompt("p1", "What did we decide?"),
              item(
                "a1",
                assistant([{ type: "text", text: `See ${contextReferenceSource(reference)}.` }]),
              ),
            ]),
          ],
          10,
        );
        await settle();
      });
      return { data, double, calls };
    }

    it("opens a tapped reference's details with its live access and excerpt", async () => {
      const { data, calls } = await showReference(LIVE);
      await fireEvent.press(screen.getByText("◇ Design notes"));
      await act(settle);
      expect(screen.getByTestId("context.details")).toBeTruthy();
      expect(calls).toEqual([
        { command: "context.reference_status", thread_id: "t2", reference_id: "ref-1" },
      ]);
      expect(screen.getByTestId("context.access")).toHaveTextContent(
        /Live read access is available/,
      );
      expect(screen.getByTestId("context.text")).toHaveTextContent("The captured excerpt.");
      expect(screen.getByText("Open thread")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("sheet.close"));
      expect(screen.queryByTestId("context.details")).toBeNull();
      await data.stop();
    });

    it("keeps a revoke when a status read already in flight answers active", async () => {
      const late = Promise.withResolvers<string>();
      const { data, double } = await showReference(LIVE, () => late.promise);
      double.dispatchResult = async () => JSON.stringify({ command: "context.reference_revoke" });
      await fireEvent.press(screen.getByText("◇ Design notes"));
      await act(settle);
      expect(screen.getByTestId("context.access")).toHaveTextContent(/Checking live access/);
      await fireEvent.press(screen.getByTestId("context.revoke"));
      await act(settle);
      expect(screen.getByTestId("context.access")).toHaveTextContent(/Live access revoked/);
      // The read sent before the revoke answers now, with the state before it.
      await act(async () => {
        late.resolve(ACTIVE);
        await settle();
      });
      expect(screen.getByTestId("context.access")).toHaveTextContent(/Live access revoked/);
      expect(screen.queryByTestId("context.revoke")).toBeNull();
      await data.stop();
    });

    it("offers a captured web source in the browser, never one with credentials", async () => {
      const web = {
        ...LIVE,
        kind: "web",
        mode: "captured",
        source: { url: "https://example.com/spec" },
      } as const;
      const { data } = await showReference(web);
      await fireEvent.press(screen.getByText("◇ Design notes"));
      expect(screen.getByText("Open in browser")).toBeTruthy();
      await data.stop();
      await screen.unmount();
      const unsafe = await showReference({
        ...web,
        source: { url: "https://user:pass@example.com/spec" },
      });
      await fireEvent.press(screen.getByText("◇ Design notes"));
      expect(screen.getByTestId("context.details")).toBeTruthy();
      expect(screen.queryByTestId("context.open")).toBeNull();
      await unsafe.data.stop();
    });
  });
});
