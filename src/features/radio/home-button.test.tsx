import {
  createNavigationContainerRef,
  type NavigationContainerRefWithCurrent,
  type NavigationState,
  type ParamListBase,
  type PartialState,
} from "@react-navigation/native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  AccessibilityInfo,
  AppState,
  type AppStateStatus,
  type EmitterSubscription,
  StyleSheet,
} from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { JsonElement, JsonNode } from "test-renderer";

import type { NativeSamples } from "../../../modules/noli-radio";
import { SAFE_AREA_METRICS } from "../../__render__/render-checks";
import { savedAppearance } from "../../__render__/memory-file";
import { ThemedNavigation } from "../../App";
import { AppearanceProvider } from "../../appearance/AppearanceProvider";
import { AppDataContext } from "../../data";
import { idleAppData } from "../conversation/__fixtures__/idle-data";
import { BUNDLED_THEME, mobileColorsFor, variantFor } from "../../ui/theme";
import { FakeEngine } from "./__fixtures__/engine";
import { fakeNetwork, json, memoryFile } from "./__fixtures__/network";
import { ArtistCache } from "./artists";
import { RadioController } from "./controller";
import { RadioContext } from "./hooks";
import { DEFAULT_SETTINGS, parseSettings, serializeSettings, SettingsStore } from "./settings";
import { TRACE_FRAME_MS } from "./waveform";

type AnyState = NavigationState | PartialState<NavigationState>;

/** Route names from the root to the focused leaf. */
function focusedPath(state: AnyState | undefined): string[] {
  if (!state) return [];
  const route = state.routes[state.index ?? state.routes.length - 1]!;
  return [route.name, ...focusedPath(route.state)];
}

/** The app's radio over a `radio.json` held in memory: the real settings store and controller. */
function radioWith(saved: string | null) {
  const file = memoryFile(saved);
  const engine = new FakeEngine();
  const radio = new RadioController({
    settings: new SettingsStore(file),
    artists: new ArtistCache(memoryFile()),
    network: fakeNetwork(async () => json({})),
    engine: () => engine,
    clock: {
      now: () => Date.now(),
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as number),
    },
    appActive: () => true,
    development: false,
  });
  return { file, engine, radio };
}

async function renderApp(radio: RadioController) {
  const ref = createNavigationContainerRef();
  await render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      {/* Home's inbox reads src/data; an idle store, as the route tests use. */}
      <AppDataContext value={idleAppData()}>
        <AppearanceProvider file={savedAppearance({ mode: "dark" })}>
          <RadioContext.Provider value={radio}>
            <ThemedNavigation navigationRef={ref} />
          </RadioContext.Provider>
        </AppearanceProvider>
      </AppDataContext>
    </SafeAreaProvider>,
  );
  await screen.findByTestId("home.screen");
  return ref;
}

async function setRadioInSettings(
  ref: NavigationContainerRefWithCurrent<ParamListBase>,
  on: boolean,
) {
  await fireEvent.press(await screen.findByTestId("home.settings"));
  await fireEvent.press(await screen.findByTestId("settings.radio"));
  const toggle = await screen.findByTestId("radioSettings.enabled");
  expect(toggle.props.value).toBe(!on);
  await fireEvent(toggle, "valueChange", on);
  await act(async () => ref.navigate("Home"));
  expect(focusedPath(ref.getRootState())).toEqual(["Home"]);
}

const ENABLED = serializeSettings({ ...DEFAULT_SETTINGS, enabled: true, disclosureAccepted: true });

const COLOURS = mobileColorsFor(variantFor(BUNDLED_THEME, "dark"));
const SINE: NativeSamples = {
  samples: Array.from({ length: 1024 }, (_, i) => 0.8 * Math.sin((2 * Math.PI * i) / 64)),
  rate: 48_000,
  ageMs: 20,
};

/** The radio glyph's tint in Home's button: the first tinted node under it. */
function glyphColour(): unknown {
  const tinted = (node: JsonNode): unknown => {
    if (typeof node === "string") return undefined;
    if (node.props.tintColor !== undefined) return node.props.tintColor;
    for (const child of node.children ?? []) {
      const colour = tinted(child);
      if (colour !== undefined) return colour;
    }
    return undefined;
  };
  const find = (node: JsonNode): JsonElement | null => {
    if (typeof node === "string") return null;
    if (node.props.testID === "home.radio") return node;
    for (const child of node.children ?? []) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  const roots = screen.toJSON();
  for (const root of Array.isArray(roots) ? roots : roots ? [roots] : []) {
    const button = find(root);
    if (button) return tinted(button);
  }
  return undefined;
}

/** A header button's laid-out width, from its own style (Jest runs no layout). */
function buttonWidth(testID: string): unknown {
  return StyleSheet.flatten(screen.getByTestId(testID).props.style)?.width;
}

/** The app on Home with the radio on and a stream live, tapped samples flowing. */
async function liveApp() {
  const { engine, radio } = radioWith(ENABLED);
  engine.samples = SINE;
  const ref = await renderApp(radio);
  await act(async () => radio.play());
  await act(async () => engine.live());
  return { engine, radio, ref };
}

// The waveform ticks while a stream is live; fake timers keep it inside act.
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe("Home's radio button", () => {
  it("appears and disappears with Settings → Radio, without a restart", async () => {
    const { file, radio } = radioWith(null);
    const ref = await renderApp(radio);
    expect(screen.queryByTestId("home.radio")).toBeNull();

    await setRadioInSettings(ref, true);
    expect(screen.getByTestId("home.radio").props.accessibilityLabel).toBe("Radio");
    expect(parseSettings(file.text).enabled).toBe(true);

    await setRadioInSettings(ref, false);
    expect(screen.queryByTestId("home.radio")).toBeNull();
    expect(parseSettings(file.text).enabled).toBe(false);
  });

  it("is there at launch when the radio was left on, and opens the player sheet", async () => {
    const { radio } = radioWith(ENABLED);
    const ref = await renderApp(radio);
    await fireEvent.press(screen.getByTestId("home.radio"));
    expect(await screen.findByTestId("radio.sheet")).toBeOnTheScreen();
    expect(focusedPath(ref.getRootState())).toEqual(["RadioPlayer"]);
  });

  it("says when audio is playing, and only then", async () => {
    const { engine, radio } = radioWith(ENABLED);
    await renderApp(radio);
    const label = () => screen.getByTestId("home.radio").props.accessibilityLabel;

    await act(async () => radio.play());
    expect(label()).toBe("Radio");
    await act(async () => engine.live());
    expect(label()).toBe("Radio, playing");
    await act(async () => radio.toggle());
    expect(radio.getSnapshot().status).toBe("paused");
    expect(label()).toBe("Radio");
  });

  it("replaces the glyph with the accent waveform only while live", async () => {
    const { engine, radio } = radioWith(ENABLED);
    await renderApp(radio);
    const trace = () => screen.queryByTestId("home.radio.trace", { includeHiddenElements: true });
    expect(glyphColour()).toBe(COLOURS.text);
    expect(trace()).toBeNull();

    await act(async () => radio.play());
    expect(trace()).toBeNull();
    await act(async () => engine.live());
    expect(trace()).toBeOnTheScreen();
    expect(glyphColour()).toBeUndefined();

    await act(async () => radio.toggle());
    expect(glyphColour()).toBe(COLOURS.text);
    expect(trace()).toBeNull();
  });

  it("keeps the idle button's width while live, LATE or LIVE: the header never reflows", async () => {
    const { engine, radio } = radioWith(ENABLED);
    await renderApp(radio);
    const idle = buttonWidth("home.radio");
    expect(idle).toBe(buttonWidth("home.settings"));

    engine.samples = SINE;
    await act(async () => radio.play());
    await act(async () => engine.live());
    await act(async () => {
      await jest.advanceTimersByTimeAsync(TRACE_FRAME_MS * 3);
    });
    expect(screen.getByTestId("home.radio.trace", { includeHiddenElements: true })).toBeTruthy();
    expect(buttonWidth("home.radio")).toBe(idle);

    engine.samples = { ...SINE, ageMs: 900 };
    await act(async () => {
      await jest.advanceTimersByTimeAsync(TRACE_FRAME_MS * 3);
    });
    expect(screen.getByText("LATE", { includeHiddenElements: true })).toBeTruthy();
    expect(buttonWidth("home.radio")).toBe(idle);
  });

  it("shows desktop's LATE or LIVE, and tells screen readers the visualizer's state", async () => {
    const { engine, radio } = radioWith(ENABLED);
    await renderApp(radio);
    // Pressable passes an empty value object through; only its text matters.
    const value = (): unknown => screen.getByTestId("home.radio").props.accessibilityValue?.text;
    engine.samples = SINE;
    await act(async () => radio.play());
    await act(async () => engine.live());
    await act(async () => {
      await jest.advanceTimersByTimeAsync(TRACE_FRAME_MS * 3);
    });
    // A fresh trace needs no words.
    expect(value()).toBeUndefined();

    engine.samples = { ...SINE, ageMs: 900 };
    await act(async () => {
      await jest.advanceTimersByTimeAsync(TRACE_FRAME_MS * 3);
    });
    expect(screen.getByText("LATE", { includeHiddenElements: true })).toBeOnTheScreen();
    expect(value()).toBe("Visualizer is catching up");
    // The label never grows with the system text size.
    expect(
      screen.getByText("LATE", { includeHiddenElements: true }).props.maxFontSizeMultiplier,
    ).toBe(1);

    await act(async () =>
      engine.emit({
        ...engine.current,
        tapError: "The stream has no audio track the tap can read.",
      }),
    );
    await act(async () => {
      await jest.advanceTimersByTimeAsync(TRACE_FRAME_MS * 3);
    });
    expect(screen.getByText("LIVE", { includeHiddenElements: true })).toBeOnTheScreen();
    expect(value()).toBe("The visualizer can't follow this station");
    expect(screen.getByTestId("home.radio").props.accessibilityLabel).toBe("Radio, playing");

    await act(async () => radio.toggle());
    expect(value()).toBeUndefined();
  });
});

describe("Home's radio waveform takes the tap", () => {
  it("only while live: not while connecting or paused", async () => {
    const { engine, radio } = radioWith(ENABLED);
    await renderApp(radio);
    await act(async () => radio.play());
    expect(engine.sampling).toBe(false);
    await act(async () => engine.live());
    expect(engine.sampling).toBe(true);
    await act(async () => radio.toggle());
    expect(engine.sampling).toBe(false);
  });

  it("only while Home is focused: Settings over it gives the tap up", async () => {
    const { engine, radio, ref } = await liveApp();
    expect(engine.sampling).toBe(true);

    await fireEvent.press(screen.getByTestId("home.settings"));
    await screen.findByTestId("settings.radio");
    expect(engine.sampling).toBe(false);
    expect(radio.getSnapshot().status).toBe("live");

    await act(async () => ref.navigate("Home"));
    expect(engine.sampling).toBe(true);
  });

  it("only while the app is in the foreground", async () => {
    let state: AppStateStatus = "active";
    const listeners = new Set<(next: AppStateStatus) => void>();
    Object.defineProperty(AppState, "currentState", { configurable: true, get: () => state });
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
      listeners.add(listener as (next: AppStateStatus) => void);
      return { remove: () => listeners.delete(listener as (next: AppStateStatus) => void) };
    });
    const { engine, radio } = await liveApp();
    expect(engine.sampling).toBe(true);

    for (const next of ["inactive", "background", "active"] as const) {
      state = next;
      await act(async () => {
        for (const listener of [...listeners]) listener(next);
      });
      expect(engine.sampling).toBe(next === "active");
    }
    expect(radio.getSnapshot().status).toBe("live");
  });

  it("never under reduced motion, which leaves the accent glyph alone", async () => {
    // Every useReducedMotion subscribes on its own (the button and its trace among them).
    const listeners = new Set<(value: boolean) => void>();
    const reduceMotion = (value: boolean) => {
      for (const listener of [...listeners]) listener(value);
    };
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
    jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation((event, handler) => {
      const listener = handler as (value: boolean) => void;
      if (event === "reduceMotionChanged") listeners.add(listener);
      // Only remove() is called on the subscription.
      return { remove: () => listeners.delete(listener) } as unknown as EmitterSubscription;
    });
    const { engine } = await liveApp();
    expect(engine.sampling).toBe(true);

    await act(async () => reduceMotion(true));
    expect(engine.sampling).toBe(false);
    expect(screen.queryByTestId("home.radio.trace", { includeHiddenElements: true })).toBeNull();
    expect(glyphColour()).toBe(COLOURS.accent);
    expect(screen.getByTestId("home.radio").props.accessibilityLabel).toBe("Radio, playing");

    await act(async () => reduceMotion(false));
    expect(engine.sampling).toBe(true);
  });
});
