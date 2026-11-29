import { getDefaultHeaderHeight } from "@react-navigation/elements";
import { NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { DEVICE, SAFE_AREA_METRICS } from "../../__render__/render-checks";
import type { AppData } from "../../data";
import { AppDataContext } from "../../data/hooks";
import { GLASS_HEADER } from "../../navigation/options";
import { threadSummary } from "../../storage/testing/fixtures";
import { settle } from "../../storage/testing/harness";
import { startData, threadItems, threadSnapshot } from "./__fixtures__/live-data";
import { Providers } from "./__fixtures__/render";
import { ConversationScreen } from "./ConversationScreen";

// The phone layout on iOS 26+: the Thread route's header is transparent
// Liquid Glass (GLASS_HEADER), so the screen starts under the header and the
// status bar. Android (and iOS before 26) gets the opaque header.
jest.mock("../../ui/GlassCapsule", () => ({
  ...jest.requireActual<object>("../../ui/GlassCapsule"),
  LIQUID_GLASS:
    jest.requireActual<{ Platform: { OS: string } }>("react-native").Platform.OS === "ios",
}));

// The real list measures natively and keeps retrying its first scroll under
// Jest; this layout is about the bar above it, so a plain view stands in.
jest.mock("@legendapp/list/keyboard", () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    KeyboardAwareLegendList: forwardRef(function MockList(props: { testID?: string }, ref) {
      useImperativeHandle(ref, () => ({ scrollToEnd: jest.fn(), scrollToIndex: jest.fn() }));
      return <View testID={props.testID} />;
    }),
  };
});

const Stack = createNativeStackNavigator();

/** Phones by their status-bar area: a notch, the Dynamic Island, and Android cutouts. */
const PHONES = Platform.select({
  ios: [
    ["notch (iPhone 14)", 47],
    ["Dynamic Island (iPhone 15)", 59],
    ["Dynamic Island (iPhone 16 Pro)", 62],
  ],
  default: [
    ["status bar", 24],
    ["camera cutout (Pixel 6)", 37],
    ["tall cutout", 48],
  ],
}) as readonly (readonly [string, number])[];

type HostNode = { type: string; props: Record<string, unknown>; children: HostNode[] | null };

/** The first rendered host element of `type`, depth first. */
function findHost(node: unknown, type: string): HostNode | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findHost(child, type);
      if (found) return found;
    }
    return null;
  }
  const host = node as HostNode;
  return host.type === type ? host : findHost(host.children, type);
}

/**
 * A thread with two messages in the Thread route's header, on a phone whose
 * status bar is `top` tall, with find open as the header's menu opens it.
 */
async function openThread(data: AppData, top: number) {
  const metrics = { ...SAFE_AREA_METRICS, insets: { ...SAFE_AREA_METRICS.insets, top } };
  await render(
    <AppDataContext.Provider value={data}>
      <Providers surface={false}>
        <SafeAreaProvider initialMetrics={metrics}>
          <NavigationContainer>
            <Stack.Navigator>
              <Stack.Screen name="Thread" options={GLASS_HEADER}>
                {() => <ConversationScreen machineId="mac" threadId="t1" findOpen />}
              </Stack.Screen>
            </Stack.Navigator>
          </NavigationContainer>
        </SafeAreaProvider>
      </Providers>
    </AppDataContext.Provider>,
  );
  await act(settle);
  return metrics;
}

const paddingTop = (testID: string) =>
  StyleSheet.flatten(screen.getByTestId(testID).props.style).paddingTop as number;

describe(`Find bar layout on ${DEVICE.name}`, () => {
  it.each(PHONES)("keeps the find field clear of the status bar with a %s", async (_name, top) => {
    const { data, double } = await startData();
    const metrics = await openThread(data, top);
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot(threadSummary("t1", 10), threadItems())],
        10,
      );
      await settle();
    });
    expect(screen.getByTestId("conversation.find.field")).toBeTruthy();
    const header = findHost(screen.toJSON(), "RNSScreenStackHeaderConfig");
    const offset = paddingTop("conversation.top");
    if (Platform.OS === "ios") {
      // Glass header over the content: the find bar starts at the header's
      // bottom edge (the navigation bar under the status bar), never inside
      // the status bar or behind the back button.
      expect(header?.props.translucent).toBe(true);
      expect(offset).toBe(getDefaultHeaderHeight(metrics.frame, false, top));
      expect(offset).toBeGreaterThan(top + 30);
    } else {
      // Opaque header: the screen is laid out below it, so the bar adds nothing.
      expect(header?.props.translucent).toBe(false);
      expect(offset).toBe(0);
    }
    await data.stop();
  });

  it("puts a thread notice below the header instead, with the find bar under it", async () => {
    const top = 59;
    const { data, double } = await startData();
    const metrics = await openThread(data, top);
    await act(async () => {
      double.send(
        double.latest("thread", "t1"),
        "thread",
        [threadSnapshot({ ...threadSummary("t1", 10), state: "archived" }, threadItems())],
        10,
      );
      await settle();
    });
    expect(screen.getByText("Archived")).toBeTruthy();
    const overlap = Platform.OS === "ios" ? getDefaultHeaderHeight(metrics.frame, false, top) : 0;
    expect(paddingTop("conversation.notices")).toBe(overlap);
    // The notice already sits below the header: no second offset above the find field.
    expect(paddingTop("conversation.top")).toBe(0);
    await data.stop();
  });
});
