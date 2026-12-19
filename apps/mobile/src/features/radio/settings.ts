import {
  clampVolume,
  cleanFavorites,
  cleanStation,
  DEFAULT_STATION,
  DEFAULT_VOLUME,
  type Station,
} from "./stations";

/** Where the settings text lives: the `radio` mobile preference (`radio.ts`), or memory in tests. */
export interface TextFile {
  read(): string | null;
  write(text: string): void;
}

/** The radio's per-device settings, kept in the `radio` mobile preference (never synced). */
export interface RadioSettings {
  /** Off until the user turns it on; nothing is fetched or played while off. */
  readonly enabled: boolean;
  /** The user has seen and accepted the third-party host disclosure. */
  readonly disclosureAccepted: boolean;
  readonly favorites: readonly Station[];
  /** The last station played, the one Play starts. */
  readonly station: Station;
  /** Selected volume, 0–100; dictation ducking never changes it. */
  readonly volume: number;
}

export const DEFAULT_SETTINGS: RadioSettings = {
  enabled: false,
  disclosureAccepted: false,
  favorites: [],
  station: DEFAULT_STATION,
  volume: DEFAULT_VOLUME,
};

const FORMAT = 1;
/** Far above 200 favourites; a larger file is not read into memory. */
export const MAX_SETTINGS_BYTES = 256 * 1024;
const FAVORITES_BUDGET = MAX_SETTINGS_BYTES - 8 * 1024;

/**
 * Settings from their saved text. Every stored station is re-validated
 * (`validStation`), the volume clamped to 0–100; a missing, malformed or
 * newer-format file gives the defaults.
 */
export function parseSettings(text: string | null): RadioSettings {
  if (text === null || text.length > MAX_SETTINGS_BYTES) return DEFAULT_SETTINGS;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return DEFAULT_SETTINGS;
  }
  if (typeof value !== "object" || value === null) return DEFAULT_SETTINGS;
  const stored = value as Record<string, unknown>;
  if (stored.format !== FORMAT) return DEFAULT_SETTINGS;
  return {
    enabled: stored.enabled === true,
    disclosureAccepted: stored.disclosureAccepted === true,
    favorites: cleanFavorites(stored.favorites),
    station: cleanStation(stored.station) ?? DEFAULT_STATION,
    volume: clampVolume(stored.volume),
  };
}

export function serializeSettings(settings: RadioSettings): string {
  return JSON.stringify({ format: FORMAT, ...settings });
}

/**
 * Reads the settings once and writes every change through. A failed read or
 * write is reported and the radio keeps working from memory, as desktop does
 * with private or read-only storage.
 */
export class SettingsStore {
  private current: RadioSettings;

  constructor(
    private readonly file: TextFile,
    private readonly report: (message: string, error: unknown) => void = console.warn,
  ) {
    let text: string | null = null;
    try {
      text = file.read();
    } catch (error) {
      report("Radio settings could not be read; using defaults", error);
    }
    this.current = parseSettings(text);
  }

  get(): RadioSettings {
    return this.current;
  }

  update(change: Partial<RadioSettings>): RadioSettings {
    const next = { ...this.current, ...change };
    const text = serializeSettings(next);
    // Favourites are the only list that grows; they stop short of the budget, so turning Radio
    // off, the volume and the station (each bounded) always fit and are never dropped on reading.
    const adds = (change.favorites?.length ?? 0) > this.current.favorites.length;
    if (adds && text.length > FAVORITES_BUDGET) {
      this.report("Radio settings are full; the change was not saved", text.length);
      return this.current;
    }
    this.current = next;
    try {
      this.file.write(text);
    } catch (error) {
      this.report("Radio settings could not be saved", error);
    }
    return this.current;
  }
}
