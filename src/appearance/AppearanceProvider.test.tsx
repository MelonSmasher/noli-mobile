import { daylightAt, EVERGRUV_ID } from "@melonsmasher/noli-presentation/themes";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { strToU8 } from "fflate";
import { useEffect } from "react";
import { Appearance, Text, type EventSubscription } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { memoryFile, savedAppearance, type MemoryFile } from "../__render__/memory-file";
import { AppearanceScreen } from "../screens/AppearanceScreen";
import { BUNDLED_THEME, mobileColorsFor, toRecord, useTheme, variantFor } from "../ui/theme";
import { API, fakeOpenVsx, json, sha256Hex, served, vsix, type Served } from "./__fixtures__/vsix";
import { AppearanceProvider, type Clock } from "./AppearanceProvider";
import { msUntilDaylightChange } from "./daylight";
import type { OpenVsxIo } from "./openvsx-host";
import {
  DEFAULT_CHOICE,
  MAX_INSTALLED_THEMES,
  MAX_SAVED_BYTES,
  maxSavedBytes,
  serializeAppearance,
} from "./store";
import { OpenVsxIoContext } from "./useOpenVsx";
import { DRACULA_THEME } from "./__fixtures__/themes";

const DRACULA = toRecord(DRACULA_THEME);
const METRICS = {
  frame: { x: 0, y: 0, width: 402, height: 874 },
  insets: { top: 59, left: 0, right: 0, bottom: 34 },
};
const screenOf = (theme = BUNDLED_THEME, appearance: "light" | "dark", label?: string | null) =>
  mobileColorsFor(variantFor(theme, appearance, { [appearance]: label ?? null })).screen;

/** Berlin, midsummer: 20:00 local is daylight, 23:30 local is night. */
const BERLIN = "Europe/Berlin";
const EVENING = new Date("2026-06-21T18:00:00Z");
const NIGHT = new Date("2026-06-21T21:30:00Z");

let mounts = 0;
/** What is on screen, read from the theme context in the same commit. */
function Probe() {
  const { themeId, variantLabel, appearance, colors } = useTheme();
  useEffect(() => {
    mounts += 1;
  }, []);
  return <Text testID="probe">{`${themeId}|${variantLabel}|${appearance}|${colors.screen}`}</Text>;
}
const probe = () => screen.getByTestId("probe").props.children as string;

const offline: OpenVsxIo = fakeOpenVsx(() => undefined).io;

async function renderAppearance(
  file: MemoryFile,
  { clock, io = offline }: { clock?: Clock; io?: OpenVsxIo } = {},
) {
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <OpenVsxIoContext value={io}>
        <AppearanceProvider file={file} clock={clock}>
          <Probe />
          <AppearanceScreen />
        </AppearanceProvider>
      </OpenVsxIoContext>
    </SafeAreaProvider>,
  );
}

let setColorScheme: jest.SpyInstance;
let osListener: ((preferences: { colorScheme: "light" | "dark" | null }) => void) | null;

beforeEach(() => {
  mounts = 0;
  osListener = null;
  jest.spyOn(Appearance, "getColorScheme").mockReturnValue("light");
  setColorScheme = jest.spyOn(Appearance, "setColorScheme").mockImplementation(() => undefined);
  jest.spyOn(Appearance, "addChangeListener").mockImplementation((listener) => {
    osListener = listener as typeof osListener;
    return { remove: () => undefined } as EventSubscription;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe("appearance modes", () => {
  it("cycles light → dark → day-night → system, repainting without a remount", async () => {
    const file = memoryFile();
    await renderAppearance(file, { clock: { now: () => NIGHT, timeZone: () => BERLIN } });
    expect(probe()).toContain(`|light|${screenOf(BUNDLED_THEME, "light")}`);

    await fireEvent.press(screen.getByTestId("appearance.mode.light"));
    expect(probe()).toContain("|light|");
    expect(setColorScheme).toHaveBeenLastCalledWith("light");

    await fireEvent.press(screen.getByTestId("appearance.mode.dark"));
    expect(probe()).toBe(
      `${EVERGRUV_ID}|Evergruv (Gruvbox Material) Dark|dark|${screenOf(BUNDLED_THEME, "dark")}`,
    );
    expect(setColorScheme).toHaveBeenLastCalledWith("dark");

    // 23:30 in Berlin: day-night is dark.
    await fireEvent.press(screen.getByTestId("appearance.mode.day-night"));
    expect(probe()).toContain("|dark|");
    expect(screen.getByTestId("appearance.modeDetail").props.children).toMatch(
      /^Approx\. daylight \d\d:\d\d–\d\d:\d\d · Europe\/Berlin\. /,
    );

    // The OS is light: System goes back to it and hands native chrome back.
    await fireEvent.press(screen.getByTestId("appearance.mode.system"));
    expect(probe()).toContain(`|light|${screenOf(BUNDLED_THEME, "light")}`);
    expect(setColorScheme).toHaveBeenLastCalledWith("unspecified");

    expect(mounts).toBe(1);
    expect(JSON.parse(file.text!).choice.mode).toBe("system");
  });

  it("follows the OS in System mode and ignores OS events while a mode overrides it", async () => {
    await renderAppearance(memoryFile());
    await act(async () => osListener!({ colorScheme: "dark" }));
    expect(probe()).toContain("|dark|");
    await fireEvent.press(screen.getByTestId("appearance.mode.light"));
    await act(async () => osListener!({ colorScheme: "dark" }));
    expect(probe()).toContain("|light|");
  });

  it("switches day-night at sunset from a timer, with a fixed clock and zone", async () => {
    jest.useFakeTimers({ now: EVENING });
    const clock = { now: () => new Date(), timeZone: () => BERLIN };
    await renderAppearance(savedAppearance({ mode: "day-night" }), { clock });
    expect(probe()).toContain("|light|");
    const wait = msUntilDaylightChange(daylightAt(EVENING, BERLIN), EVENING, BERLIN);
    // Sunset in Berlin on 21 June is about 21:33 local, 1 h 33 min after 20:00;
    // the timer re-checks at most hourly, so two ticks reach it.
    expect(wait).toBe(60 * 60_000 + 1000);
    await act(async () => jest.advanceTimersByTime(wait));
    expect(probe()).toContain("|light|");
    await act(async () => jest.advanceTimersByTime(40 * 60_000));
    expect(probe()).toContain("|dark|");
    expect(mounts).toBe(1);
  });

  it("reads the clock when Day/Night is chosen after sunset passed in another mode", async () => {
    jest.useFakeTimers({ now: EVENING });
    const clock = { now: () => new Date(), timeZone: () => BERLIN };
    await renderAppearance(savedAppearance({ mode: "light" }), { clock });
    // 20:00 → 22:00 in Berlin, past the 21:33 sunset, with no foreground event.
    await act(async () => jest.advanceTimersByTime(2 * 60 * 60_000));
    expect(daylightAt(new Date(), BERLIN).dark).toBe(true);
    expect(probe()).toContain("|light|");
    await fireEvent.press(screen.getByTestId("appearance.mode.day-night"));
    expect(probe()).toContain("|dark|");
    expect(setColorScheme).toHaveBeenLastCalledWith("dark");
    expect(mounts).toBe(1);
  });

  it("reads the time zone when Day/Night is chosen after the zone changed in another mode", async () => {
    jest.useFakeTimers({ now: EVENING });
    let zone = BERLIN;
    const clock = { now: () => new Date(), timeZone: () => zone };
    await renderAppearance(savedAppearance({ mode: "light" }), { clock });
    // 18:00 UTC: 20:00 in Berlin (day), 03:00 in Tokyo (night). The zone changes
    // with no foreground event and no time passing.
    zone = "Asia/Tokyo";
    expect(daylightAt(EVENING, BERLIN).dark).toBe(false);
    expect(daylightAt(EVENING, zone).dark).toBe(true);
    await fireEvent.press(screen.getByTestId("appearance.mode.day-night"));
    expect(probe()).toContain("|dark|");
    expect(screen.getByTestId("appearance.modeDetail").props.children).toContain("Asia/Tokyo");
  });

  it("uses the chosen variant per appearance and keeps the slot across modes", async () => {
    const file = savedAppearance({ theme: DRACULA.id, mode: "dark" }, [DRACULA]);
    await renderAppearance(file);
    expect(probe()).toBe(`${DRACULA.id}|Dracula Theme|dark|${screenOf(DRACULA, "dark")}`);
    await fireEvent.press(screen.getByTestId("appearance.variant.Dracula Theme Soft"));
    expect(probe()).toBe(
      `${DRACULA.id}|Dracula Theme Soft|dark|${screenOf(DRACULA, "dark", "Dracula Theme Soft")}`,
    );
    // Dracula has no light variant: Light shows its dark slot, as desktop.
    await fireEvent.press(screen.getByTestId("appearance.mode.light"));
    expect(probe()).toContain("|Dracula Theme Soft|dark|");
    expect(setColorScheme).toHaveBeenLastCalledWith("dark");
  });
});

describe("saved per device", () => {
  it("restores the choice and installed theme on a cold start", async () => {
    const file = savedAppearance({}, [DRACULA]);
    const first = await renderAppearance(file);
    await fireEvent.press(screen.getByTestId(`appearance.theme.${DRACULA.id}`));
    await fireEvent.press(screen.getByTestId("appearance.mode.dark"));
    await fireEvent.press(screen.getByTestId("appearance.variant.Dracula Theme Soft"));
    await first.unmount();
    // A new process reads only the file: the first render already shows the choice.
    await renderAppearance(file);
    expect(probe()).toBe(
      `${DRACULA.id}|Dracula Theme Soft|dark|${screenOf(DRACULA, "dark", "Dracula Theme Soft")}`,
    );
  });

  it("falls back to Evergruv when the chosen theme's record is corrupted", async () => {
    const broken = JSON.parse(JSON.stringify(DRACULA));
    broken.variants[0].colors["editor.background"] = "not a colour";
    await renderAppearance(savedAppearance({ theme: DRACULA.id, mode: "dark" }, [broken]));
    expect(probe()).toBe(
      `${EVERGRUV_ID}|Evergruv (Gruvbox Material) Dark|dark|${screenOf(BUNDLED_THEME, "dark")}`,
    );
    expect(screen.queryByTestId(`appearance.theme.${DRACULA.id}`)).toBeNull();
  });

  it("lists Evergruv alone on a fresh install, without a remove button", async () => {
    await renderAppearance(memoryFile());
    expect(screen.getByTestId(`appearance.theme.${EVERGRUV_ID}`)).toBeTruthy();
    expect(screen.queryByTestId(`appearance.remove.${EVERGRUV_ID}`)).toBeNull();
    expect(screen.queryAllByTestId(/^appearance\.theme\./)).toHaveLength(1);
  });

  it("uninstalls the active theme back to Evergruv and saves it", async () => {
    const file = savedAppearance({ theme: DRACULA.id, mode: "dark" }, [DRACULA]);
    await renderAppearance(file);
    await fireEvent.press(screen.getByTestId(`appearance.remove.${DRACULA.id}`));
    expect(probe()).toContain(`${EVERGRUV_ID}|`);
    expect(JSON.parse(file.text!)).toMatchObject({
      choice: { theme: EVERGRUV_ID, mode: "dark" },
      installed: [],
    });
  });
});

describe("Open VSX on the Appearance screen", () => {
  /** Dracula 2.25.1 repackaged from the fixture record, served as open-vsx.org would. */
  async function draculaRegistry() {
    const id = { namespace: "dracula-theme", name: "theme-dracula", version: "2.25.1" };
    const base = `${API}/${id.namespace}/${id.name}/${id.version}/file`;
    const manifest = {
      publisher: id.namespace,
      name: id.name,
      version: id.version,
      license: "MIT",
      contributes: {
        themes: DRACULA_THEME.variants.map((v, i) => ({
          label: v.label,
          uiTheme: "vs-dark",
          path: `./theme/${i}.json`,
        })),
      },
    };
    const files: Record<string, Uint8Array> = { "package.json": json(manifest) };
    DRACULA_THEME.variants.forEach(
      (v, i) => (files[`theme/${i}.json`] = json({ colors: v.colors })),
    );
    const pkg = vsix(files);
    const checksum = strToU8(
      `${await sha256Hex(pkg)}  ${id.namespace}.${id.name}-${id.version}.vsix`,
    );
    const routes: Record<string, Served> = {
      [`${base}/package.json`]: served(json(manifest)),
      [`${base}/${id.namespace}.${id.name}-${id.version}.vsix`]: served(pkg),
      [`${base}/${id.namespace}.${id.name}-${id.version}.sha256`]: served(checksum),
    };
    const search = {
      extensions: [
        {
          ...id,
          displayName: "Dracula Theme Official",
          description: "The official Dracula Theme.",
          downloadCount: 436492,
          files: {
            download: `${base}/${id.namespace}.${id.name}-${id.version}.vsix`,
            sha256: `${base}/${id.namespace}.${id.name}-${id.version}.sha256`,
          },
        },
      ],
    };
    return fakeOpenVsx((url) =>
      url.startsWith(`${API}/-/search?`) ? served(json(search)) : routes[url],
    );
  }

  it("searches from a suggestion chip, installs, repaints and saves the record", async () => {
    const registry = await draculaRegistry();
    const file = savedAppearance({ mode: "dark" });
    await renderAppearance(file, { io: registry.io });
    await fireEvent.press(screen.getByTestId("appearance.suggestion.Dracula"));
    const install = await screen.findByTestId(`appearance.install.${DRACULA.id}`);
    expect(new URL(registry.requested[0]!).searchParams.get("query")).toBe("Dracula");
    await fireEvent.press(install);
    await screen.findByTestId(`appearance.use.${DRACULA.id}`);
    expect(probe()).toBe(`${DRACULA.id}|Dracula Theme|dark|${screenOf(DRACULA, "dark")}`);
    expect(mounts).toBe(1);
    const saved = JSON.parse(file.text!);
    expect(saved.choice.theme).toBe(DRACULA.id);
    expect(saved.installed).toEqual([{ ...DRACULA, name: "Dracula Theme Official" }]);
    expect(registry.files.filter((f) => f.exists)).toEqual([]);
  });

  it("offers every desktop suggestion chip", async () => {
    await renderAppearance(memoryFile());
    for (const chip of ["Catppuccin", "Dracula", "Nord", "Tokyo Night", "GitHub", "Rosé Pine"]) {
      expect(screen.getByTestId(`appearance.suggestion.${chip}`)).toBeTruthy();
    }
  });

  it("keeps Evergruv working offline and says Open VSX is unreachable", async () => {
    await renderAppearance(savedAppearance({ mode: "dark" }));
    await fireEvent.press(screen.getByTestId("appearance.suggestion.Nord"));
    expect((await screen.findByTestId("appearance.searchError")).props).toBeTruthy();
    expect(screen.getByText("Open VSX is unreachable.")).toBeTruthy();
    expect(probe()).toContain(`${EVERGRUV_ID}|`);
  });

  /** What the Dracula install from `draculaRegistry` saves. */
  const INSTALLED = { ...DRACULA, name: "Dracula Theme Official" };
  const copies = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ ...DRACULA, id: `acme.copy-${i}` }));

  async function installDracula(file: MemoryFile) {
    const registry = await draculaRegistry();
    const rendered = await renderAppearance(file, { io: registry.io });
    await fireEvent.press(screen.getByTestId("appearance.suggestion.Dracula"));
    await fireEvent.press(await screen.findByTestId(`appearance.install.${DRACULA.id}`));
    return rendered;
  }

  it(`installs a theme into the last of ${MAX_INSTALLED_THEMES} places`, async () => {
    const file = savedAppearance({ mode: "dark" }, copies(MAX_INSTALLED_THEMES - 1));
    await installDracula(file);
    await screen.findByTestId(`appearance.use.${DRACULA.id}`);
    expect(probe()).toContain(`${DRACULA.id}|`);
    expect(JSON.parse(file.text!).installed).toHaveLength(MAX_INSTALLED_THEMES);
    expect(screen.queryByTestId("appearance.installError")).toBeNull();
  });

  it(`refuses a theme past ${MAX_INSTALLED_THEMES} and says storage is full`, async () => {
    const file = savedAppearance({ mode: "dark" }, copies(MAX_INSTALLED_THEMES));
    const before = file.text;
    await installDracula(file);
    expect((await screen.findByTestId("appearance.installError")).props).toBeTruthy();
    expect(
      screen.getByText(
        `Theme storage is full (${MAX_INSTALLED_THEMES} themes). Remove a theme to install Dracula Theme Official.`,
      ),
    ).toBeTruthy();
    expect(probe()).toContain(`${EVERGRUV_ID}|`);
    expect(screen.queryByTestId(`appearance.theme.${DRACULA.id}`)).toBeNull();
    expect(file.text).toBe(before);
  });

  /**
   * Dracula 2.25.0 saved next to a filler theme sized so that, after updating
   * to 2.25.1, the largest choice among them would save exactly `bytes`.
   */
  function savedForUpdateTo(bytes: number): MemoryFile {
    const old = { ...INSTALLED, version: "2.25.0" };
    const filler = { ...DRACULA, id: "acme.filler", name: "" };
    const padded = { ...filler, name: "x".repeat(bytes - maxSavedBytes([filler, INSTALLED])) };
    return savedAppearance({ mode: "dark" }, [old, padded]);
  }

  const savedIds = (file: MemoryFile) =>
    (JSON.parse(file.text!).installed as { id: string; version: string }[]).map(
      (t) => `${t.id}@${t.version}`,
    );

  it("applies an update that fills storage, then keeps every later choice saved", async () => {
    const file = savedForUpdateTo(MAX_SAVED_BYTES);
    const first = await installDracula(file);
    await screen.findByTestId(`appearance.use.${DRACULA.id}`);
    expect(savedIds(file)).toEqual([`acme.filler@${DRACULA.version}`, `${DRACULA.id}@2.25.1`]);
    // The choices that grow the saved file most: the longest mode and style labels.
    await fireEvent.press(screen.getByTestId("appearance.mode.day-night"));
    await fireEvent.press(screen.getByTestId("appearance.variant.Dracula Theme Soft"));
    expect(new TextEncoder().encode(file.text!).byteLength).toBeLessThanOrEqual(MAX_SAVED_BYTES);
    // Evergruv has the longest id (one style per appearance, so no style rows).
    await fireEvent.press(screen.getByTestId(`appearance.theme.${EVERGRUV_ID}`));
    expect(new TextEncoder().encode(file.text!).byteLength).toBeLessThanOrEqual(MAX_SAVED_BYTES);
    expect(screen.queryByTestId("appearance.storageNotice")).toBeNull();
    const chosen = probe();
    await first.unmount();
    // Relaunch: every installed theme and the last choice are still there.
    await renderAppearance(file);
    expect(probe()).toBe(chosen);
    expect(screen.getByTestId(`appearance.theme.${DRACULA.id}`)).toBeTruthy();
    expect(screen.getByTestId("appearance.theme.acme.filler")).toBeTruthy();
    expect(screen.queryByTestId("appearance.storageNotice")).toBeNull();
  });

  it("installs into exactly full storage, then keeps mode and style choices across a relaunch", async () => {
    const filler = { ...DRACULA, id: "acme.filler", name: "" };
    const name = "x".repeat(MAX_SAVED_BYTES - maxSavedBytes([filler, INSTALLED]));
    const file = savedAppearance({ mode: "dark" }, [{ ...filler, name }]);
    const first = await installDracula(file);
    await screen.findByTestId(`appearance.use.${DRACULA.id}`);
    await fireEvent.press(screen.getByTestId("appearance.mode.day-night"));
    await fireEvent.press(screen.getByTestId("appearance.variant.Dracula Theme Soft"));
    const chosen = probe();
    await first.unmount();
    await renderAppearance(file);
    expect(probe()).toBe(chosen);
    expect(savedIds(file)).toEqual([`acme.filler@${DRACULA.version}`, `${DRACULA.id}@2.25.1`]);
    expect(JSON.parse(file.text!).choice).toMatchObject({
      theme: DRACULA.id,
      mode: "day-night",
      dark: "Dracula Theme Soft",
    });
  });

  it("refuses an update that would leave no room for choices and keeps the installed version", async () => {
    const file = savedForUpdateTo(MAX_SAVED_BYTES + 1);
    const before = file.text;
    await installDracula(file);
    expect((await screen.findByTestId("appearance.installError")).props).toBeTruthy();
    expect(
      screen.getByText(
        `Theme storage is full (${MAX_SAVED_BYTES / 1024} KB). Remove a theme to install Dracula Theme Official.`,
      ),
    ).toBeTruthy();
    expect(file.text).toBe(before);
    expect(screen.getByTestId(`appearance.install.${DRACULA.id}`)).toBeTruthy();
    expect(probe()).toContain(`${EVERGRUV_ID}|`);
  });

  it("does not write a choice that would take a full saved file over the cap", async () => {
    // A file at exactly the cap in Dark, as an earlier version could save it.
    const filler = { ...DRACULA, id: "acme.filler", name: "" };
    const choice = { ...DEFAULT_CHOICE, mode: "dark" as const };
    const size = new TextEncoder().encode(
      serializeAppearance({ choice, installed: [filler] }),
    ).byteLength;
    const full = { ...filler, name: "x".repeat(MAX_SAVED_BYTES - size) };
    const file = savedAppearance(choice, [full]);
    const before = file.text;
    const first = await renderAppearance(file);
    // "day-night" is five bytes longer than "dark".
    await fireEvent.press(screen.getByTestId("appearance.mode.day-night"));
    expect(file.text).toBe(before);
    expect(
      screen.getByText(
        `This change is not saved: theme storage is full (${MAX_SAVED_BYTES / 1024} KB). Remove a theme; the last saved appearance is kept.`,
      ),
    ).toBeTruthy();
    await first.unmount();
    await renderAppearance(file);
    expect(screen.getByTestId("appearance.theme.acme.filler")).toBeTruthy();
    expect(screen.queryByTestId("appearance.storageNotice")).toBeNull();
  });

  it("says so when saved themes over the limit were not loaded", async () => {
    await renderAppearance(savedAppearance({}, copies(MAX_INSTALLED_THEMES + 1)));
    expect(screen.getByTestId("appearance.storageNotice")).toBeTruthy();
    expect(
      screen.getByText(
        `1 saved theme was over the limit of ${MAX_INSTALLED_THEMES} and not loaded.`,
      ),
    ).toBeTruthy();
    expect(screen.queryAllByTestId(/^appearance\.theme\./)).toHaveLength(MAX_INSTALLED_THEMES + 1);
  });
});
