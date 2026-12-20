import { AsyncResult } from "effect/reactivity";

import gtConfig from "../../gt.config.json";

export const DEFAULT_LOCALE = gtConfig.defaultLocale;
export const SUPPORTED_LOCALES: ReadonlyArray<string> = [DEFAULT_LOCALE, ...gtConfig.locales];

/**
 * The language setting to follow: the saved one, unset meaning English. While the saved settings
 * can't be read, the device's: the user's choice is unknown, and English may not be one they read.
 */
export function languageSettingOf(
  preferences: AsyncResult.AsyncResult<{ readonly language?: string }, unknown>,
): string {
  if (AsyncResult.isSuccess(preferences)) return preferences.value.language ?? DEFAULT_LOCALE;
  return AsyncResult.isFailure(preferences) ? "system" : DEFAULT_LOCALE;
}
