import { describe, expect, it } from "vite-plus/test";

import {
  languageAndRegion,
  systemVoiceFor,
  usableSystemVoices,
  type SystemVoice,
} from "./systemVoices";

const voice = (
  identifier: string,
  language: string,
  requiresNetwork: boolean | undefined,
  quality = "Default",
): SystemVoice => ({
  identifier,
  language,
  quality,
  ...(requiresNetwork === undefined ? {} : { requiresNetwork }),
});

const android = [
  voice("en-us-x-iom-network", "en-US", true, "Enhanced"),
  voice("en-us-x-iol-local", "en-US", false),
  voice("en-gb-x-gbb-local", "en-GB", false, "Enhanced"),
  voice("de-de-x-deb-network", "de-DE", true),
  voice("fr-fr-unflagged", "fr-FR", undefined),
];

describe("usableSystemVoices", () => {
  it("keeps only Android voices that speak on the phone", () => {
    expect(usableSystemVoices(android, "android").map((entry) => entry.identifier)).toEqual([
      "en-us-x-iol-local",
      "en-gb-x-gbb-local",
    ]);
  });

  it("keeps every iOS voice", () => {
    expect(usableSystemVoices(android, "ios")).toHaveLength(android.length);
  });
});

describe("systemVoiceFor", () => {
  it("keeps a chosen voice that speaks on the phone", () => {
    expect(systemVoiceFor(android, "android", "en-gb-x-gbb-local", "en-US")).toBe(
      "en-gb-x-gbb-local",
    );
  });

  it("keeps a chosen offline voice in another language, since the user picked it", () => {
    expect(systemVoiceFor(android, "android", "en-us-x-iol-local", "de-DE")).toBe(
      "en-us-x-iol-local",
    );
  });

  it("never reads with a chosen network voice on Android, and picks an offline one instead", () => {
    expect(systemVoiceFor(android, "android", "en-us-x-iom-network", "en-US")).toBe(
      "en-us-x-iol-local",
    );
  });

  it("prefers the exact language tag, then the same language", () => {
    expect(systemVoiceFor(android, "android", "", "en-US")).toBe("en-us-x-iol-local");
    expect(systemVoiceFor(android, "android", "", "en")).toBe("en-gb-x-gbb-local");
    expect(systemVoiceFor(android, "android", "", "en_AU")).toBe("en-gb-x-gbb-local");
  });

  it("matches a device tag with a script or Android 14's extensions by language and region", () => {
    expect(systemVoiceFor(android, "android", "", "en-US-u-mu-celsius")).toBe("en-us-x-iol-local");
    expect(systemVoiceFor(android, "android", "", "en-Latn-US")).toBe("en-us-x-iol-local");
  });

  it("matches voices that Java still labels with retired language codes", () => {
    const hebrew = [voice("he-il-x-local", "iw-IL", false)];
    expect(systemVoiceFor(hebrew, "android", "", "he-IL")).toBe("he-il-x-local");
    const indonesian = [voice("id-id-x-local", "in-ID", false)];
    expect(systemVoiceFor(indonesian, "android", "", "id")).toBe("id-id-x-local");
  });

  it("finds no Android voice when only network or unflagged voices read the language", () => {
    expect(systemVoiceFor(android, "android", "", "de-DE")).toBeNull();
    expect(systemVoiceFor(android, "android", "", "fr")).toBeNull();
    expect(systemVoiceFor([], "android", "", "en-US")).toBeNull();
  });

  it("leaves iOS on the system default unless a listed voice is chosen", () => {
    expect(systemVoiceFor([], "ios", "", "en-US")).toBe("");
    expect(systemVoiceFor(android, "ios", "missing", "en-US")).toBe("");
    expect(systemVoiceFor(android, "ios", "de-de-x-deb-network", "en-US")).toBe(
      "de-de-x-deb-network",
    );
  });
});

describe("languageAndRegion", () => {
  it("keeps language and region, and drops scripts and extensions", () => {
    expect(languageAndRegion("zh-Hant-TW")).toEqual({ language: "zh", region: "tw" });
    expect(languageAndRegion("en_US")).toEqual({ language: "en", region: "us" });
    expect(languageAndRegion("es-419")).toEqual({ language: "es", region: "419" });
    expect(languageAndRegion("de-DE-u-fw-mon-x-private")).toEqual({ language: "de", region: "de" });
    expect(languageAndRegion("ji")).toEqual({ language: "yi", region: null });
  });
});
