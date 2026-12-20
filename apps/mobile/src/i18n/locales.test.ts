import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_LOCALE, languageSettingOf } from "./locales";

describe("the language setting to follow", () => {
  it("is the saved one, and English while none is saved", () => {
    expect(languageSettingOf(AsyncResult.success({ language: "ja" }))).toBe("ja");
    expect(languageSettingOf(AsyncResult.success({}))).toBe(DEFAULT_LOCALE);
  });

  it("is English while the settings load, and the device's while they can't be read", () => {
    expect(languageSettingOf(AsyncResult.initial(true))).toBe(DEFAULT_LOCALE);
    expect(languageSettingOf(AsyncResult.failure(Cause.fail("unreadable")))).toBe("system");
  });
});
