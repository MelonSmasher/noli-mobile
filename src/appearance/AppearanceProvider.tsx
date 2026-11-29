import {
  daylightAt,
  daylightLabel,
  EVERGRUV_ID,
  type Appearance,
  type Daylight,
} from "@melonsmasher/noli-presentation/themes";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState, Appearance as NativeAppearance } from "react-native";

import {
  BUNDLED_THEME,
  slotsFor,
  ThemeProvider,
  type ThemeRecord,
  type ThemeRecordVariant,
} from "../ui/theme";
import { msUntilDaylightChange } from "./daylight";
import { appearanceFile } from "./native-io";
import {
  capacityError,
  loadAppearance,
  MAX_SAVED_BYTES,
  savedText,
  type Choice,
  type Mode,
  type StoredAppearance,
  type TextFile,
} from "./store";

/** Where day-night reads the time; tests fix both. */
export interface Clock {
  now(): Date;
  timeZone(): string;
}

const DEVICE_CLOCK: Clock = {
  now: () => new Date(),
  timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
};

export interface AppearanceValue {
  /** Evergruv, re-read from the package on every launch. */
  readonly builtin: ThemeRecord;
  readonly installed: readonly ThemeRecord[];
  /** Evergruv first, then installed themes. */
  readonly themes: readonly ThemeRecord[];
  readonly choice: Choice;
  /** The chosen theme, or Evergruv when it is not installed (any more). */
  readonly theme: ThemeRecord;
  /** The light and dark variants the automatic modes use. */
  readonly slots: Record<Appearance, ThemeRecordVariant>;
  /** The appearance the mode asks for now. */
  readonly appearance: Appearance;
  readonly daylight: Daylight;
  /** "Approx. daylight 06:12–19:48 · Europe/Berlin". */
  readonly daylightDescription: string;
  /** Switches theme, keeping the mode (System stays System). */
  selectTheme(id: string): void;
  setMode(mode: Mode): void;
  /** Makes a variant its appearance's slot. */
  selectVariant(variant: ThemeRecordVariant): void;
  /**
   * Adds or updates an installed theme and makes it active. Returns why it
   * cannot when theme storage would be over its limits (nothing changes then).
   */
  install(theme: ThemeRecord): string | null;
  uninstall(id: string): void;
  /**
   * Why saved themes were not loaded at launch, or why the last change could
   * not be saved; null when neither.
   */
  readonly storageNotice: string | null;
}

const AppearanceContext = createContext<AppearanceValue | null>(null);

type NativeScheme = Appearance | "unspecified";

export interface AppearanceProviderProps {
  /** Where the choice and installed themes are saved; app storage by default. */
  readonly file?: TextFile;
  readonly clock?: Clock;
  readonly children: ReactNode;
}

/** The OS scheme as an appearance; dark when unknown, like the theme context. */
const asAppearance = (scheme: string | null | undefined): Appearance =>
  scheme === "light" ? "light" : "dark";

/**
 * The device's theme choice (desktop `AppearancePreference`): installed
 * themes, mode and slots, saved per device. Every change is a plain state
 * update from the tap's handler, so React renders it urgently and the next
 * frame is fully repainted; native chrome follows through
 * `Appearance.setColorScheme` before paint.
 */
export function AppearanceProvider({
  file = appearanceFile,
  clock = DEVICE_CLOCK,
  children,
}: AppearanceProviderProps) {
  const [launch] = useState(() => loadAppearance(file));
  const [stored, setStored] = useState<StoredAppearance>(launch);
  // The OS appearance, read before this provider overrides it; updated only
  // while no override is set (an override hides the OS setting on iOS).
  const [system, setSystem] = useState<Appearance>(() =>
    asAppearance(NativeAppearance.getColorScheme()),
  );
  const [now, setNow] = useState(() => clock.now());
  const [timeZone, setTimeZone] = useState(() => clock.timeZone());
  const override = useRef<NativeScheme>("unspecified");

  const { choice, installed } = stored;
  const themes = useMemo(() => [BUNDLED_THEME, ...installed], [installed]);
  const theme = themes.find((t) => t.id === choice.theme) ?? BUNDLED_THEME;
  const slots = useMemo(
    () => slotsFor(theme, { light: choice.light, dark: choice.dark }),
    [theme, choice.light, choice.dark],
  );
  const daylight = useMemo(() => daylightAt(now, timeZone), [now, timeZone]);
  const appearance: Appearance =
    choice.mode === "system"
      ? system
      : choice.mode === "day-night"
        ? daylight.dark
          ? "dark"
          : "light"
        : choice.mode;
  // System mode leaves native chrome to the OS, so OS changes stay observable;
  // the other modes set it to the variant on screen.
  const nativeScheme: NativeScheme =
    choice.mode === "system" ? "unspecified" : slots[appearance].appearance;

  const applyNativeScheme = useCallback((scheme: NativeScheme) => {
    if (override.current === scheme) return;
    override.current = scheme;
    NativeAppearance.setColorScheme(scheme);
  }, []);
  useLayoutEffect(() => applyNativeScheme(nativeScheme), [applyNativeScheme, nativeScheme]);

  useEffect(() => {
    const subscription = NativeAppearance.addChangeListener(({ colorScheme }) => {
      if (override.current === "unspecified") setSystem(asAppearance(colorScheme));
    });
    return () => subscription.remove();
  }, []);

  // Day-night: re-check on foreground and at the next sunrise or sunset.
  const readClock = useCallback(() => {
    setNow(clock.now());
    setTimeZone(clock.timeZone());
  }, [clock]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") readClock();
    });
    return () => subscription.remove();
  }, [readClock]);
  useEffect(() => {
    if (choice.mode !== "day-night") return;
    const timer = setTimeout(readClock, msUntilDaylightChange(daylight, now, timeZone));
    return () => clearTimeout(timer);
  }, [choice.mode, readClock, daylight, now, timeZone]);

  // Saved after the repaint is committed, never in the tap's frame. A state
  // over the cap is not written (launch would reject the file): the last
  // saved file stays and Appearance says the change is not kept.
  const loaded = useRef<StoredAppearance>(stored);
  const text = useMemo(() => savedText(stored), [stored]);
  const saveError =
    text === null
      ? `This change is not saved: theme storage is full (${MAX_SAVED_BYTES / 1024} KB). Remove a theme; the last saved appearance is kept.`
      : null;
  useEffect(() => {
    if (loaded.current === stored || text === null) return;
    try {
      file.write(text);
    } catch (cause) {
      console.warn("Could not save the appearance; it applies until the app closes.", cause);
    }
  }, [file, stored, text]);

  // The committed state, for an install that finishes after other changes (an
  // uninstall during its download must stay uninstalled).
  const committed = useRef<StoredAppearance>(stored);
  useLayoutEffect(() => {
    committed.current = stored;
  }, [stored]);

  const value = useMemo<AppearanceValue>(() => {
    const selectTheme = (id: string) =>
      setStored((s) => ({
        ...s,
        choice: { theme: id, mode: s.choice.mode, light: null, dark: null },
      }));
    return {
      builtin: BUNDLED_THEME,
      installed,
      themes,
      choice,
      theme,
      slots,
      appearance,
      daylight,
      daylightDescription: `${daylightLabel(daylight)} · ${timeZone}`,
      selectTheme,
      setMode: (mode) => {
        if (mode === "system") {
          // Back on the OS setting before this render: if it did not change while
          // overridden no event comes and the native value is current; if it did,
          // the change event follows.
          applyNativeScheme("unspecified");
          setSystem(asAppearance(NativeAppearance.getColorScheme()));
        }
        // Outside day-night the clock is read only on foreground, so switching
        // to it reads it in the same batch: the first render uses the time now.
        if (mode === "day-night") readClock();
        setStored((s) => ({ ...s, choice: { ...s.choice, mode } }));
      },
      selectVariant: (variant) =>
        setStored((s) => ({ ...s, choice: { ...s.choice, [variant.appearance]: variant.label } })),
      install: (record) => {
        const current = committed.current;
        const next: StoredAppearance = {
          installed: [...current.installed.filter((t) => t.id !== record.id), record],
          choice: { theme: record.id, mode: current.choice.mode, light: null, dark: null },
        };
        const error = capacityError(next.installed, record.name);
        if (error === null) setStored(next);
        return error;
      },
      uninstall: (id) =>
        setStored((s) => ({
          installed: s.installed.filter((t) => t.id !== id),
          choice:
            s.choice.theme === id
              ? { theme: EVERGRUV_ID, mode: s.choice.mode, light: null, dark: null }
              : s.choice,
        })),
      storageNotice: saveError ?? launch.notice,
    };
  }, [
    applyNativeScheme,
    readClock,
    launch.notice,
    saveError,
    installed,
    themes,
    choice,
    theme,
    slots,
    appearance,
    daylight,
    timeZone,
  ]);

  return (
    <AppearanceContext value={value}>
      <ThemeProvider
        theme={theme}
        appearance={appearance}
        slots={{ light: choice.light, dark: choice.dark }}
      >
        {children}
      </ThemeProvider>
    </AppearanceContext>
  );
}

export function useAppearance(): AppearanceValue {
  const value = use(AppearanceContext);
  if (!value) throw new Error("useAppearance must be used inside AppearanceProvider");
  return value;
}
