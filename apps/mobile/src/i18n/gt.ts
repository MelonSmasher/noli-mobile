import { resolveLocaleSelection } from "@noli/client-runtime/locales";
import { getNativeLocales, initializeGT } from "gt-react-native";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

// Committed catalogs, so forks and offline installs never reach GT's CDN. English is the source.
// Required on demand: Metro runs every statically imported module at startup, and only one
// locale's catalog is ever used. Nothing here reads storage: screens shown before the storage
// gate opens (the still screens in index.ts) translate with it too.
const CATALOGS: Readonly<Record<string, () => unknown>> = {
  es: () => require("./translations/es.json"),
  zh: () => require("./translations/zh.json"),
  "pt-BR": () => require("./translations/pt-BR.json"),
  fr: () => require("./translations/fr.json"),
  de: () => require("./translations/de.json"),
  ja: () => require("./translations/ja.json"),
  ko: () => require("./translations/ko.json"),
  pl: () => require("./translations/pl.json"),
  ru: () => require("./translations/ru.json"),
  sv: () => require("./translations/sv.json"),
};

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations: async (locale: string) => CATALOGS[locale]?.() ?? {},
});

/** The catalog the device's languages pick, before the saved language can be read. */
export function deviceCatalogLocale(): string {
  return resolveLocaleSelection("system", getNativeLocales(), SUPPORTED_LOCALES, DEFAULT_LOCALE)
    .catalogLocale;
}
