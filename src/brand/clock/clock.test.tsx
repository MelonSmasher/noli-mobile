import { NavigationContainer, NavigationContext, useNavigation } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { ICON_NAMES } from "@melonsmasher/noli-presentation/brand";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ReactNode, useEffect } from "react";
import {
  AppState,
  type AppStateStatus,
  type NativeEventSubscription,
  Pressable,
  Text,
} from "react-native";

import { ThemeProvider } from "../../ui/theme";
import { BrailleSpinner } from "../Braille";
import { BrandGalleryScreen } from "../gallery/BrandGalleryScreen";
import { ClockMeter } from "../gallery/ClockMeter";
import { NoliMark } from "../NoliLogo";
import {
  BrandClockProvider,
  type ClockStatus,
  type ManualFrameSource,
  useClockStatus,
} from "./BrandClock";
import { ClockController } from "./controller";
import { ViewabilityStore, ViewableRow } from "./visibility";

/** Frames on demand: `frames()` runs the clock's tick only while the controller lets it run. */
class ManualFrames implements ManualFrameSource {
  running = false;
  private tick: ((dtMs: number) => void) | undefined;

  setRunning(running: boolean) {
    this.running = running;
  }

  attach(tick: (dtMs: number) => void) {
    this.tick = tick;
    return () => {
      this.tick = undefined;
    };
  }

  frames(count: number, dtMs = 1000 / 60) {
    for (let i = 0; i < count; i++) if (this.running) this.tick?.(dtMs);
  }
}

/** The clock status as of the last commit, published from an effect. */
const probe: { status?: ClockStatus } = {};
function Probe() {
  const status = useClockStatus();
  useEffect(() => {
    probe.status = status;
  });
  return null;
}
const frameCount = () => probe.status!.frames.get();

function renderClock(children: ReactNode, { reducedMotion = false } = {}) {
  const source = new ManualFrames();
  const result = render(
    <ThemeProvider appearance="dark">
      <BrandClockProvider reducedMotion={reducedMotion} frameSource={source}>
        <Probe />
        {children}
      </BrandClockProvider>
    </ThemeProvider>,
  );
  return { source, result };
}

function Quiet() {
  return <Text>quiet</Text>;
}

let appStateListeners: ((state: AppStateStatus) => void)[] = [];
beforeEach(() => {
  appStateListeners = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.push(listener as (state: AppStateStatus) => void);
    return { remove: () => undefined } as NativeEventSubscription;
  });
});
afterEach(() => jest.restoreAllMocks());

describe("shared animation clock", () => {
  it("runs one frame callback per frame while a visible motif animates", async () => {
    const { source, result } = renderClock(
      <>
        <BrailleSpinner />
        <NoliMark working />
      </>,
    );
    await result;
    expect(probe.status!.running).toBe(true);
    source.frames(30);
    // Two motifs, one clock: one callback per frame, not one per motif.
    expect(frameCount()).toBe(30);
  });

  it("stops when the only animating row scrolls off screen and resumes when it returns", async () => {
    const store = new ViewabilityStore();
    const { source, result } = renderClock(
      <ViewableRow store={store} rowKey="row-1">
        <BrailleSpinner />
      </ViewableRow>,
    );
    await result;
    await act(() => store.update(["row-1"]));
    source.frames(10);
    expect(frameCount()).toBe(10);

    await act(() => store.update(["row-2", "row-3"]));
    expect(probe.status!.running).toBe(false);
    source.frames(10);
    expect(frameCount()).toBe(10);

    await act(() => store.update(["row-1"]));
    source.frames(5);
    expect(frameCount()).toBe(15);
  });

  it("keeps running for the rows still on screen", async () => {
    const store = new ViewabilityStore();
    const { source, result } = renderClock(
      <>
        <ViewableRow store={store} rowKey="a">
          <BrailleSpinner />
        </ViewableRow>
        <ViewableRow store={store} rowKey="b">
          <BrailleSpinner />
        </ViewableRow>
      </>,
    );
    await result;
    await act(() => store.update(["a", "b"]));
    await act(() => store.update(["b"]));
    source.frames(4);
    expect(frameCount()).toBe(4);
  });

  it("stops while the app is in the background", async () => {
    const { source, result } = renderClock(<BrailleSpinner />);
    await result;
    source.frames(3);
    await act(() => appStateListeners.forEach((listener) => listener("background")));
    expect(probe.status!.running).toBe(false);
    const time = probe.status!.frames.get();
    source.frames(20);
    expect(frameCount()).toBe(time);
    await act(() => appStateListeners.forEach((listener) => listener("active")));
    source.frames(2);
    expect(frameCount()).toBe(5);
  });

  it("stops when the motif's screen loses focus", async () => {
    const Stack = createNativeStackNavigator();
    function Live() {
      const navigation = useNavigation<{ navigate: (name: string) => void }>();
      return (
        <>
          <BrailleSpinner />
          <Pressable testID="go" onPress={() => navigation.navigate("Quiet")}>
            <Text>go</Text>
          </Pressable>
        </>
      );
    }
    const { source, result } = renderClock(
      <NavigationContainer>
        <Stack.Navigator>
          <Stack.Screen name="Live" component={Live} />
          <Stack.Screen name="Quiet" component={Quiet} />
        </Stack.Navigator>
      </NavigationContainer>,
    );
    await result;
    source.frames(6);
    expect(frameCount()).toBe(6);

    await fireEvent.press(await screen.findByTestId("go"));
    await screen.findByText("quiet");
    expect(probe.status!.running).toBe(false);
    source.frames(30);
    expect(frameCount()).toBe(6);
  });

  it("never runs under reduced motion", async () => {
    const { source, result } = renderClock(
      <>
        <BrailleSpinner />
        <NoliMark working />
      </>,
      { reducedMotion: true },
    );
    await result;
    expect(probe.status!.running).toBe(false);
    source.frames(30);
    expect(frameCount()).toBe(0);
  });
});

describe("brand gallery", () => {
  const Stack = createNativeStackNavigator();
  const layout = (y: number, height: number) => ({
    nativeEvent: { layout: { x: 0, y, width: 400, height } },
  });

  it("pauses motifs in sections scrolled out of the viewport", async () => {
    const { source, result } = renderClock(
      <NavigationContainer>
        <Stack.Navigator>
          <Stack.Screen name="Gallery" component={BrandGalleryScreen} />
        </Stack.Navigator>
      </NavigationContainer>,
    );
    await result;
    const gallery = await screen.findByTestId("brand.gallery");
    // Sections 400 pt tall, one after another, in an 800 pt viewport.
    const sections = screen.getAllByTestId(/^brand\.section\./);
    for (const [index, section] of sections.entries()) {
      await fireEvent(section, "layout", layout(100 + index * 400, 400));
    }
    await fireEvent(gallery, "layout", layout(0, 800));
    // The top sections (working mark, spinners) are on screen.
    expect(probe.status!.running).toBe(true);
    source.frames(5);
    expect(frameCount()).toBe(5);

    // Scroll to the last two sections: static icons and provider marks only.
    const offset = 100 + (sections.length - 2) * 400;
    await fireEvent.scroll(gallery, {
      nativeEvent: {
        contentOffset: { x: 0, y: offset },
        layoutMeasurement: { width: 400, height: 800 },
      },
    });
    expect(screen.getByTestId("brand.section.Provider marks")).toBeTruthy();
    expect(probe.status!.running).toBe(false);
    source.frames(30);
    expect(frameCount()).toBe(5);

    // Back to the top: the clock resumes.
    await fireEvent.scroll(gallery, {
      nativeEvent: {
        contentOffset: { x: 0, y: 0 },
        layoutMeasurement: { width: 400, height: 800 },
      },
    });
    source.frames(2);
    expect(frameCount()).toBe(7);
  });

  // The screenshot regression opens one section per link.
  it("shows only the section a ?section= link names, without the live meter", async () => {
    const { result } = renderClock(
      <NavigationContainer>
        <Stack.Navigator>
          <Stack.Screen
            name="Gallery"
            component={BrandGalleryScreen}
            initialParams={{ section: "Thinking effort" }}
          />
        </Stack.Navigator>
      </NavigationContainer>,
    );
    await result;
    await screen.findByTestId("brand.gallery");
    expect(screen.getAllByTestId(/^brand\.section\./).map((node) => node.props.testID)).toEqual([
      "brand.section.Thinking effort",
    ]);
    expect(screen.queryByTestId("brand.stress")).toBeNull();
    expect(screen.queryByTestId("brand.clockMeter")).toBeNull();
  });

  it("captures every section, and every icon once, in the screenshot flow", async () => {
    const { result } = renderClock(
      <NavigationContainer>
        <Stack.Navigator>
          <Stack.Screen name="Gallery" component={BrandGalleryScreen} />
        </Stack.Navigator>
      </NavigationContainer>,
    );
    await result;
    await screen.findByTestId("brand.gallery");
    const flow = readFileSync(join(__dirname, "../../../e2e/brand-gallery.yaml"), "utf8");
    const captured = [...flow.matchAll(/SECTION: "([^"]+)"/g)].map(([, title]) =>
      title!.replace(/\\\\/g, ""),
    );
    const sections = screen.getAllByTestId(/^brand\.section\./);
    expect(captured).toEqual(
      sections.map((node) => (node.props.testID as string).slice("brand.section.".length)),
    );
    // The icon grid is split so each linked section fits one phone screen.
    const icons = sections
      .filter((node) => (node.props.testID as string).startsWith("brand.section.Icons "))
      .map((node) => within(node).getAllByTestId(/^brand\.icon\./).length);
    expect(icons.every((count) => count <= 35)).toBe(true);
    expect(icons.reduce((sum, count) => sum + count, 0)).toBe(ICON_NAMES.length);
  });
});

describe("ClockMeter", () => {
  /** Live 1 s sample intervals and JS frame requests made while the meter is mounted. */
  function trackSampling() {
    const { setInterval: set, clearInterval: clear, requestAnimationFrame: request } = globalThis;
    const intervals = new Set<unknown>();
    let requests = 0;
    jest.spyOn(globalThis, "setInterval").mockImplementation(((
      callback: () => void,
      ms?: number,
    ) => {
      const id = set(callback, ms);
      if (ms === 1000) intervals.add(id);
      return id;
    }) as typeof setInterval);
    jest.spyOn(globalThis, "clearInterval").mockImplementation((id) => {
      intervals.delete(id);
      clear(id);
    });
    jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
      requests += 1;
      return request(callback);
    });
    return {
      intervals: () => intervals.size,
      /** JS frame requests during `ms` of real time. */
      async requestsDuring(ms: number) {
        const before = requests;
        await act(() => new Promise((resolve) => setTimeout(resolve, ms)));
        return requests - before;
      },
    };
  }

  it("stops sampling (frame loop and interval) while the app is in the background", async () => {
    const sampling = trackSampling();
    const { result } = renderClock(<ClockMeter />);
    await result;
    expect(sampling.intervals()).toBe(1);
    expect(await sampling.requestsDuring(100)).toBeGreaterThan(0);

    await act(() => appStateListeners.forEach((listener) => listener("background")));
    expect(sampling.intervals()).toBe(0);
    expect(await sampling.requestsDuring(100)).toBe(0);

    await act(() => appStateListeners.forEach((listener) => listener("active")));
    expect(sampling.intervals()).toBe(1);
    expect(await sampling.requestsDuring(100)).toBeGreaterThan(0);
  });

  it("stops sampling while its screen is not focused", async () => {
    const sampling = trackSampling();
    let focused = true;
    const listeners = new Set<() => void>();
    const navigation = {
      isFocused: () => focused,
      addListener: (_event: string, listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const { result } = renderClock(
      <NavigationContext.Provider value={navigation as never}>
        <ClockMeter />
      </NavigationContext.Provider>,
    );
    await result;
    expect(sampling.intervals()).toBe(1);

    focused = false;
    await act(() => listeners.forEach((listener) => listener()));
    expect(sampling.intervals()).toBe(0);
    expect(await sampling.requestsDuring(100)).toBe(0);

    focused = true;
    await act(() => listeners.forEach((listener) => listener()));
    expect(sampling.intervals()).toBe(1);
  });
});

describe("ClockController", () => {
  it("runs only with a consumer, in the foreground, without reduced motion", () => {
    const calls: boolean[] = [];
    const controller = new ClockController({ setRunning: (running) => calls.push(running) });
    const release = controller.acquire();
    controller.setAppActive(false);
    controller.setAppActive(true);
    controller.setReducedMotion(true);
    controller.setReducedMotion(false);
    release();
    release(); // releasing twice does not drop another motif's hold
    expect(controller.consumerCount).toBe(0);
    expect(calls).toEqual([true, false, true, false, true, false]);
  });
});
