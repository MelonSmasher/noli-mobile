import { useSyncExternalStore } from "react";

import type { TextFile } from "../../appearance/store";

/**
 * This phone's own settings that no feature owns: kept in
 * one small file on the device, never sent to a server. Appearance, the
 * terminal, the composer and the radio keep their own files.
 */
export interface DeviceSettings {
  /** Haptics on taps, swipes, pairing and streaming text (ui/haptics). */
  readonly haptics: boolean;
}

export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = { haptics: true };

/** Anything unreadable or unknown falls back to its default, field by field. */
export function parseDeviceSettings(text: string | null): DeviceSettings {
  if (text === null) return DEFAULT_DEVICE_SETTINGS;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return DEFAULT_DEVICE_SETTINGS;
  }
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return {
    haptics: typeof record.haptics === "boolean" ? record.haptics : DEFAULT_DEVICE_SETTINGS.haptics,
  };
}

/**
 * Reads the file once, applies every value as soon as it is known (at first
 * read and on each change, so nothing waits for a restart) and saves each
 * change. A failed save keeps the value for this run.
 */
export class DeviceSettingsStore {
  private value: DeviceSettings | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly file: TextFile,
    private readonly apply: (settings: DeviceSettings) => void,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get = (): DeviceSettings => {
    if (this.value === null) {
      try {
        this.value = parseDeviceSettings(this.file.read());
      } catch {
        this.value = DEFAULT_DEVICE_SETTINGS;
      }
      this.apply(this.value);
    }
    return this.value;
  };

  set(update: Partial<DeviceSettings>): void {
    this.value = { ...this.get(), ...update };
    this.apply(this.value);
    try {
      this.file.write(JSON.stringify(this.value));
    } catch {
      // Applied for this run; the next launch reads the last saved value.
    }
    for (const listener of this.listeners) listener();
  }
}

export function useDeviceSettings(store: DeviceSettingsStore): DeviceSettings {
  return useSyncExternalStore(store.subscribe, store.get);
}
