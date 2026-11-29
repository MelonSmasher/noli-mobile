import type { Mode } from "@melonsmasher/noli-presentation/terminal";
import { useSyncExternalStore } from "react";

import type { TextFile } from "../../appearance/store";

/**
 * Device-local terminal settings, as desktop keeps them in its own storage
 * (`terminal-appearance.svelte.ts`): predictive echo `adaptive | always |
 * never` (default adaptive), shell integration for new shells (default on;
 * raw-mode prediction needs it) and the text size. Nothing else about a
 * terminal is saved: no input, output or terminal ids.
 */
export interface TerminalPreferences {
  readonly prediction: Mode;
  readonly shellIntegration: boolean;
  readonly fontSize: number;
}

export const FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20] as const;

export const DEFAULT_PREFERENCES: TerminalPreferences = {
  prediction: "adaptive",
  shellIntegration: true,
  fontSize: 13,
};

const MODES: Readonly<Record<Mode, true>> = { adaptive: true, always: true, never: true };

/** Reads saved preferences; anything unreadable or unknown falls back to its default. */
export function parsePreferences(text: string | null): TerminalPreferences {
  if (text === null) return DEFAULT_PREFERENCES;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return DEFAULT_PREFERENCES;
  }
  if (typeof value !== "object" || value === null) return DEFAULT_PREFERENCES;
  const prediction =
    "prediction" in value &&
    typeof value.prediction === "string" &&
    Object.hasOwn(MODES, value.prediction)
      ? (value.prediction as Mode)
      : DEFAULT_PREFERENCES.prediction;
  const shellIntegration =
    "shellIntegration" in value && typeof value.shellIntegration === "boolean"
      ? value.shellIntegration
      : DEFAULT_PREFERENCES.shellIntegration;
  const fontSize =
    "fontSize" in value && FONT_SIZES.some((size) => size === value.fontSize)
      ? (value.fontSize as number)
      : DEFAULT_PREFERENCES.fontSize;
  return { prediction, shellIntegration, fontSize };
}

/** One step larger (+1) or smaller (-1) along `FONT_SIZES`, clamped. */
export function stepFontSize(size: number, step: 1 | -1): number {
  const index = FONT_SIZES.findIndex((candidate) => candidate >= size);
  const at = index === -1 ? FONT_SIZES.length - 1 : index;
  return FONT_SIZES[Math.max(0, Math.min(FONT_SIZES.length - 1, at + step))]!;
}

export class PreferenceStore {
  private value: TerminalPreferences | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly file: TextFile) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get = (): TerminalPreferences => {
    if (this.value === null) {
      try {
        this.value = parsePreferences(this.file.read());
      } catch {
        this.value = DEFAULT_PREFERENCES;
      }
    }
    return this.value;
  };

  set(update: Partial<TerminalPreferences>): void {
    this.value = { ...this.get(), ...update };
    try {
      this.file.write(JSON.stringify(this.value));
    } catch {
      // The setting still applies for this session.
    }
    for (const listener of this.listeners) listener();
  }
}

export function usePreferences(store: PreferenceStore): TerminalPreferences {
  return useSyncExternalStore(store.subscribe, store.get);
}
