import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { createStaticNavigation } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, render, screen } from "@testing-library/react-native";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import type { NativeSamples, NativeState } from "../../../modules/noli-radio";
import {
  contrastFailures,
  DEVICE,
  routeSubtree,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../../__render__/render-checks";
import {
  BUNDLED_THEME,
  mobileColorsFor,
  ThemeProvider,
  useTheme,
  variantFor,
} from "../../ui/theme";
import { BrandClockProvider } from "../../brand";
import { AppDataContext, type AppData } from "../../data";
import { idleAppData } from "../conversation/__fixtures__/idle-data";
import { startSettingsData, type SettingsData } from "../settings/__fixtures__/harness";
import { HomeTitle } from "../../navigation/HomeTitle";
import { HomeHeaderActions } from "../../screens/HomeScreen";
import { FakeEngine } from "./__fixtures__/engine";
import { fakeNetwork, json, memoryFile } from "./__fixtures__/network";
import { ArtistCache } from "./artists";
import { RadioController } from "./controller";
import { RadioContext } from "./hooks";
import { RadioPlayerScreen } from "./RadioPlayerScreen";
import { RadioSettingsScreen } from "./RadioSettingsScreen";
import { DEFAULT_SETTINGS, serializeSettings, SettingsStore, type RadioSettings } from "./settings";
import { PRESETS } from "./stations";
import { TRACE_FRAME_MS } from "./waveform";

const NIGHTRIDE = PRESETS[1]!;
const native = {
  id: NIGHTRIDE.id,
  name: NIGHTRIDE.name,
  url: NIGHTRIDE.url,
  provider: NIGHTRIDE.provider,
};
const SINE: NativeSamples = {
  samples: Array.from({ length: 1024 }, (_, i) => 0.8 * Math.sin((2 * Math.PI * i) / 64)),
  rate: 48_000,
  ageMs: 20,
};

/**
 * Home's whole header bar at the narrowest and widest supported iPhones:
 * the wordmark and the buttons as the native bar places
 * them (16 pt margins, title left, item right), the radio button with its
 * waveform while live.
 */
const HEADER_WIDTHS = {
  "iPhone SE": 375,
  "iPhone 17 Pro Max": 440,
  // The narrowest Android window (split screen), where the header is tightest.
  "320 dp window": 320,
} as const;
type HeaderPhone = keyof typeof HEADER_WIDTHS;
const BAR_MARGIN = 18;

function headerHost(phone: HeaderPhone) {
  const width = HEADER_WIDTHS[phone];
  return function HeaderHost() {
    const { colors } = useTheme();
    return (
      <View
        testID="header"
        style={{
          width,
          height: 54,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: BAR_MARGIN,
          backgroundColor: colors.screen,
        }}
      >
        <HomeTitle />
        <HomeHeaderActions />
      </View>
    );
  };
}

const Stack = createNativeStackNavigator({
  screenOptions: { headerShown: false },
  screens: {
    HeaderSE: headerHost("iPhone SE"),
    HeaderProMax: headerHost("iPhone 17 Pro Max"),
    HeaderNarrow: headerHost("320 dp window"),
    RadioPlayer: RadioPlayerScreen,
    RadioSettings: RadioSettingsScreen,
  },
});
const Navigation = createStaticNavigation(Stack);

interface Case {
  readonly settings?: Partial<RadioSettings>;
  readonly state?: Partial<NativeState>;
  readonly samples?: NativeSamples | null;
  readonly icecast?: string;
  /** The data layer Home's header reads; an idle one (nothing paired) by default. */
  readonly data?: AppData;
}

type Route = "HeaderSE" | "HeaderProMax" | "HeaderNarrow" | "RadioPlayer" | "RadioSettings";

async function renderCase(appearance: Appearance, route: Route, testID: string, options: Case) {
  const engine = new FakeEngine();
  engine.current = {
    status: "stopped",
    station: native,
    error: null,
    tapError: null,
    ...options.state,
  };
  engine.samples = options.samples ?? null;
  const network = fakeNetwork(async (url) =>
    url.includes("status-json")
      ? json({ icestats: { source: { listenurl: NIGHTRIDE.url, title: options.icecast ?? "" } } })
      : json({
          results: [
            {
              wrapperType: "artist",
              artistName: "Kavinsky",
              artistLinkUrl: "https://music.apple.com/us/artist/kavinsky/185853",
            },
          ],
        }),
  );
  const radio = new RadioController({
    settings: new SettingsStore(
      memoryFile(
        serializeSettings({ ...DEFAULT_SETTINGS, station: NIGHTRIDE, ...options.settings }),
      ),
    ),
    artists: new ArtistCache(memoryFile()),
    network,
    engine: () => engine,
    clock: {
      now: () => Date.now(),
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as number),
    },
    appActive: () => true,
    development: false,
  });
  await render(
    <GestureHandlerRootView>
      <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
        {/* Home's header reads src/data and draws the brand wordmark. */}
        <AppDataContext value={options.data ?? idleAppData()}>
          <ThemeProvider appearance={appearance}>
            <BrandClockProvider reducedMotion={false}>
              <RadioContext.Provider value={radio}>
                <Navigation
                  linking={{ enabled: false, prefixes: [] }}
                  initialState={{ routes: [{ name: route }] }}
                />
              </RadioContext.Provider>
            </BrandClockProvider>
          </ThemeProvider>
        </AppDataContext>
      </SafeAreaProvider>
    </GestureHandlerRootView>,
  );
  await screen.findByTestId(testID);
  // Metadata requests and three trace frames.
  await act(async () => {
    await jest.advanceTimersByTimeAsync(TRACE_FRAME_MS * 3);
  });
  return routeSubtree(screen.toJSON(), testID);
}

const LIVE: Case = {
  settings: { enabled: true, disclosureAccepted: true, favorites: [NIGHTRIDE], volume: 40 },
  state: { status: "live" },
  samples: SINE,
  icecast: "Kavinsky - Nightcall",
};

const CASES: Record<string, readonly [Route, string, Case]> = {
  "Home header, iPhone SE, radio off": ["HeaderSE", "header", {}],
  "Home header, iPhone SE, radio live": ["HeaderSE", "header", LIVE],
  "Home header, iPhone 17 Pro Max, radio off": ["HeaderProMax", "header", {}],
  "Home header, iPhone 17 Pro Max, radio live": ["HeaderProMax", "header", LIVE],
  "player before enabling": ["RadioPlayer", "radio.sheet", {}],
  "player live": ["RadioPlayer", "radio.sheet", LIVE],
  "player failed": [
    "RadioPlayer",
    "radio.sheet",
    { ...LIVE, state: { status: "error", error: "HTTP 503." } },
  ],
  "settings off": ["RadioSettings", "radioSettings.screen", {}],
  "settings on": ["RadioSettings", "radioSettings.screen", LIVE],
};

beforeEach(() => {
  jest.useFakeTimers({ now: 1_800_000_000_000 });
  setDevice();
});
afterEach(() => jest.useRealTimers());

describe.each(["light", "dark"] as Appearance[])(
  `radio on ${DEVICE.name}, Evergruv %s`,
  (appearance) => {
    it.each(Object.keys(CASES))("%s", async (name) => {
      const [route, testID, options] = CASES[name]!;
      const tree = await renderCase(appearance, route, testID, options);
      const screenColour = mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;
      expect(contrastFailures(tree, screenColour)).toEqual([]);
      expect(stable(tree)).toMatchSnapshot();
    });
  },
);

/**
 * The tightest header: a 320 dp window with a paired
 * machine connecting, so the wordmark carries its connection spinner. The
 * live radio button keeps the idle width, so the bar holds the same items
 * whether or not the radio plays.
 */
describe.each(["light", "dark"] as Appearance[])(
  `Home header in a 320 dp window, a machine connecting, Evergruv %s`,
  (appearance) => {
    let h: SettingsData;
    beforeEach(async () => {
      // The data harness settles on real timers; the trace runs on fake ones after.
      jest.useRealTimers();
      h = await startSettingsData();
      await h.setMachines([
        {
          id: "mac",
          label: "studio",
          state: { state: "connecting", attempt: 2, stage: "handshake" },
        },
      ]);
      jest.useFakeTimers({ now: 1_800_000_000_000 });
    });
    afterEach(async () => {
      jest.useRealTimers();
      await h.stop();
    });

    it.each([
      ["radio off", {}],
      ["radio live", LIVE],
    ] as const)("%s", async (_name, options) => {
      const tree = await renderCase(appearance, "HeaderNarrow", "header", {
        ...options,
        data: h.data,
      });
      expect(screen.getByTestId("home.connection.connecting")).toBeTruthy();
      const screenColour = mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;
      expect(contrastFailures(tree, screenColour)).toEqual([]);
      expect(stable(tree)).toMatchSnapshot();
    });
  },
);

describe("radio surfaces", () => {
  it("shows the credit with the artist link and the host disclosure before enabling", async () => {
    await renderCase("dark", "RadioPlayer", "radio.sheet", LIVE);
    expect(screen.getByTestId("radio.artist").props.accessibilityLabel).toBe(
      "Kavinsky, open artist page",
    );
    expect(screen.getByText("Nightcall")).toBeTruthy();

    await renderCase("dark", "RadioPlayer", "radio.sheet", {});
    expect(screen.getByTestId("radio.disclosure")).toBeTruthy();
    expect(screen.getByText("*.api.radio-browser.info")).toBeTruthy();
    expect(screen.getByText("itunes.apple.com, musicbrainz.org")).toBeTruthy();
    expect(screen.queryByTestId("radio.toggle")).toBeNull();
  });
});
