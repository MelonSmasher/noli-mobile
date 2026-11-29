import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { act, fireEvent, screen, within } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import type { JsonElement } from "test-renderer";

import {
  contrastFailures,
  DEVICE,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../__render__/render-checks";
import { idleAppData } from "../features/conversation/__fixtures__/idle-data";
import { homeControls } from "../features/inbox/home-controls";
import {
  layOut,
  renderScreen,
  settle,
  startData,
  type RealData,
} from "../features/tasks/testing/real-data";
import { SPACE } from "../ui/metrics";
import { BUNDLED_THEME, mobileColorsFor, variantFor } from "../ui/theme";
import { HomeScreen } from "./HomeScreen";

// Home's bottom follows T3 per platform. iOS: a floating bar
// with the filter menu, the search field and New thread (T3's iOS 26
// Mail-style toolbar, drawn in JS on the app's glass). Android: T3's list
// toolbar at the top and its New thread FAB at the bottom right, folding on
// scroll.

/** The rendered element carrying `testID`, with everything inside it. */
function rendered(testID: string): JsonElement {
  const visit = (node: JsonElement | string): JsonElement | null => {
    if (typeof node === "string") return null;
    if (node.props.testID === testID) return node;
    for (const child of node.children ?? []) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  const tree = screen.toJSON();
  for (const node of Array.isArray(tree) ? tree : tree ? [tree] : []) {
    const found = visit(node);
    if (found) return found;
  }
  throw new Error(`nothing rendered carries ${testID}`);
}

let real: RealData | null = null;
beforeEach(() => {
  setDevice();
  homeControls.reset();
});
afterEach(async () => {
  await real?.stop();
  real = null;
});

const SAFE_BOTTOM = SAFE_AREA_METRICS.insets.bottom;

async function openHome(appearance: Appearance) {
  real = await startData();
  await renderScreen(real.data, HomeScreen as never, {}, appearance);
  await layOut("inbox.list");
  await act(async () => {
    for (let round = 0; round < 4; round++) await settle();
  });
}

/** Where the list's content ends: the space it keeps past the last row. */
function listEnd(): number | string | undefined {
  return StyleSheet.flatten(screen.getByTestId("inbox.list").props.contentContainerStyle)
    .paddingBottom;
}

async function scrollList(y: number) {
  await act(async () => {
    fireEvent.scroll(screen.getByTestId("inbox.list"), {
      nativeEvent: {
        contentOffset: { x: 0, y },
        contentSize: { width: 402, height: 3_000 },
        layoutMeasurement: { width: 402, height: 874 },
      },
    });
    await settle();
  });
}

describe.each(["light", "dark"] as Appearance[])(
  `Home's bottom chrome on ${DEVICE.name}, Evergruv %s`,
  (appearance) => {
    it("follows T3's arrangement, clears the list's end and keeps contrast", async () => {
      await openHome(appearance);
      const screenColour = mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;
      if (Platform.OS === "ios") {
        // Filter on the left, search in the middle, New thread on the right.
        const order = screen
          .getByTestId("home.bottomBar.row")
          .children.flatMap((child) => (typeof child === "string" ? [] : [child.props.testID]));
        expect(order).toEqual([
          "home.bottomBar.filter",
          "home.bottomBar.search",
          "home.bottomBar.compose",
        ]);
        expect(screen.getByTestId("home.compose").props.accessibilityLabel).toBe("New thread");
        expect(screen.getByTestId("home.search").props.accessibilityLabel).toBe("Search threads");
        expect(screen.queryByTestId("home.searchToolbar")).toBeNull();
        // It rides the keyboard: up by the keyboard less the safe area its
        // padding already holds.
        expect(screen.getByTestId("home.bottomBar.keyboard").props.offset).toEqual({
          closed: 0,
          opened: SAFE_BOTTOM,
        });
        // The list ends clear of the bar at whatever height Dynamic Type gives it.
        await act(async () => {
          fireEvent(screen.getByTestId("home.bottomBar.row"), "layout", {
            nativeEvent: { layout: { x: 0, y: 0, width: 374, height: 61 } },
          });
          await settle();
        });
        expect(listEnd()).toBe(61 + SPACE.xs + SPACE.md);
        // Typing filters the inbox through the shared controls.
        await fireEvent.changeText(screen.getByTestId("home.search"), "pair");
        expect(homeControls.get().filters.search).toBe("pair");
        expect(screen.getByTestId("home.search").props.value).toBe("pair");
        const bar = rendered("home.bottomBar.keyboard");
        expect(contrastFailures(bar, screenColour)).toEqual([]);
        expect(stable(bar)).toMatchSnapshot();
      } else {
        expect(screen.queryByTestId("home.bottomBar.keyboard")).toBeNull();
        // T3's list toolbar stays at the top; the FAB sits at the bottom right.
        expect(screen.getByTestId("home.searchToolbar")).toBeOnTheScreen();
        const fab = screen.getByTestId("home.compose");
        expect(fab.props.accessibilityLabel).toBe("New thread");
        expect(within(fab).getByText("New thread")).toBeOnTheScreen();
        expect(listEnd()).toBe(Math.max(SAFE_BOTTOM, 16) + 16 + 56 + SPACE.md);
        const extended = rendered("home.compose");
        expect(contrastFailures(extended, screenColour)).toEqual([]);
        expect(stable(extended)).toMatchSnapshot();
        // Scrolling down folds it to its icon; the spoken label stays.
        await scrollList(200);
        expect(within(screen.getByTestId("home.compose")).queryByText("New thread")).toBeNull();
        expect(screen.getByTestId("home.compose").props.accessibilityLabel).toBe("New thread");
        expect(stable(rendered("home.compose"))).toMatchSnapshot();
        // Scrolling back up unfolds it before the top.
        await scrollList(150);
        expect(
          within(screen.getByTestId("home.compose")).getByText("New thread"),
        ).toBeOnTheScreen();
      }
    });
  },
);

it("keeps T3's iOS bar before a machine is paired; Android's FAB waits for one", async () => {
  await renderScreen(idleAppData(), HomeScreen as never, {});
  await screen.findByTestId("home.pair");
  if (Platform.OS === "ios") {
    expect(screen.getByTestId("home.bottomBar.keyboard")).toBeOnTheScreen();
    expect(screen.getByTestId("home.compose")).toBeOnTheScreen();
  } else {
    expect(screen.queryByTestId("home.compose")).toBeNull();
  }
});
