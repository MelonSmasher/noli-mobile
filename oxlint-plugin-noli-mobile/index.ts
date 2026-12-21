import { definePlugin } from "@oxlint/plugins";

import expoImageMemoryCache from "./rules/expo-image-memory-cache.ts";
import noAmbiguousDetailNavigation from "./rules/no-ambiguous-detail-navigation.ts";
import noMobilePullRequestGlyphLiterals from "./rules/no-mobile-pull-request-glyph-literals.ts";
import noMobileUniwindThemeEscapeHatches from "./rules/no-mobile-uniwind-theme-escape-hatches.ts";
import secureStoreDeviceOnly from "./rules/secure-store-device-only.ts";

/**
 * Upstream's lint rules for its phone app, which Noli's own plugin dropped with the app
 * (section 4.1 of .noli-port/PORT-PLAN.md), and this repository's own. The rest come from Noli's.
 */
export default definePlugin({
  meta: {
    name: "noli-mobile",
  },
  rules: {
    "expo-image-memory-cache": expoImageMemoryCache,
    "no-ambiguous-detail-navigation": noAmbiguousDetailNavigation,
    "no-mobile-pull-request-glyph-literals": noMobilePullRequestGlyphLiterals,
    "no-mobile-uniwind-theme-escape-hatches": noMobileUniwindThemeEscapeHatches,
    "secure-store-device-only": secureStoreDeviceOnly,
  },
});
