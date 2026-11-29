import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { act, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { JsonElement } from "test-renderer";

import type { NativeSamples } from "../../../modules/noli-radio";
import {
  contrastFailures,
  DEVICE,
  routeSubtree,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../../__render__/render-checks";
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
import { DEFAULT_SETTINGS, serializeSettings, SettingsStore } from "./settings";
import { PRESETS } from "./stations";
import { TRACE_FRAME_MS } from "./waveform";

const NIGHTRIDE = PRESETS[1]!;

type Case = "radio off" | "radio on" | "radio live" | "radio live, reduced motion";
const CASES: readonly Case[] = [
  "radio off",
  "radio on",
  "radio live",
  "radio live, reduced motion",
];

/** A 750 Hz sine as the native tap hands it over: a steady, readable trace. */
const SINE: NativeSamples = {
  samples: Array.from({ length: 1024 }, (_, i) => 0.8 * Math.sin((2 * Math.PI * i) / 64)),
  rate: 48_000,
  ageMs: 20,
};

/**
 * The testIDs of the header's fixed button group, in order: the children of
 * the node holding Settings: the radio button sits first among them.
 */
function buttonGroup(node: JsonElement): (string | undefined)[] | null {
  const children = (node.children ?? []).filter(
    (child): child is JsonElement => typeof child !== "string",
  );
  if (children.some((child) => child.props.testID === "home.settings")) {
    return children.map((child) => child.props.testID as string | undefined);
  }
  for (const child of children) {
    const group = buttonGroup(child);
    if (group) return group;
  }
  return null;
}

/** Home, header included, over a saved `radio.json`; "live" has Nightride playing a sine. */
async function renderHome(appearance: Appearance, name: Case) {
  const engine = new FakeEngine();
  const radio = new RadioController({
    settings: new SettingsStore(
      memoryFile(
        serializeSettings({
          ...DEFAULT_SETTINGS,
          station: NIGHTRIDE,
          enabled: name !== "radio off",
          disclosureAccepted: name !== "radio off",
        }),
      ),
    ),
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
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(name === "radio live, reduced motion");
  if (name.startsWith("radio live")) {
    engine.samples = SINE;
    radio.play(NIGHTRIDE);
    engine.live();
  }
  await render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      {/* Home's inbox reads src/data: an idle store, nothing paired. */}
      <AppDataContext value={idleAppData()}>
        <AppearanceProvider file={savedAppearance({ mode: appearance })}>
          <RadioContext.Provider value={radio}>
            <ThemedNavigation />
          </RadioContext.Provider>
        </AppearanceProvider>
      </AppDataContext>
    </SafeAreaProvider>,
  );
  await screen.findByTestId("home.screen");
  await act(async () => {
    await jest.advanceTimersByTimeAsync(TRACE_FRAME_MS * 3);
  });
  return routeSubtree(screen.toJSON(), "home.screen");
}

beforeEach(() => {
  jest.useFakeTimers({ now: 1_800_000_000_000 });
  setDevice();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe.each(["light", "dark"] as Appearance[])(
  `Home header on ${DEVICE.name}, Evergruv %s`,
  (appearance) => {
    it.each(CASES)("%s", async (name) => {
      const tree = await renderHome(appearance, name);
      const button = screen.queryByTestId("home.radio");
      if (name === "radio off") expect(button).toBeNull();
      else
        expect(button?.props.accessibilityLabel).toBe(
          name === "radio on" ? "Radio" : "Radio, playing",
        );
      // The waveform only while live with motion allowed.
      expect(
        screen.queryByTestId("home.radio.trace", { includeHiddenElements: true }) !== null,
      ).toBe(name === "radio live");
      // First in the header's fixed button group, then Settings and Metrics
      // on both platforms: search, filters and New thread are at the bottom.
      expect(buttonGroup(tree)).toEqual([
        ...(name === "radio off" ? [] : ["home.radio"]),
        "home.settings",
        "home.metrics",
      ]);
      const screenColour = mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;
      expect(contrastFailures(tree, screenColour)).toEqual([]);
      expect(stable(tree)).toMatchSnapshot();
    });
  },
);
