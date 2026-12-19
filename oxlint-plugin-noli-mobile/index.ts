import { definePlugin } from "@oxlint/plugins";

import noAmbiguousDetailNavigation from "./rules/no-ambiguous-detail-navigation.ts";
import noMobilePullRequestGlyphLiterals from "./rules/no-mobile-pull-request-glyph-literals.ts";
import noMobileUniwindThemeEscapeHatches from "./rules/no-mobile-uniwind-theme-escape-hatches.ts";

/**
 * Upstream's lint rules for its phone app, which Noli's own plugin dropped with the app
 * (section 4.1 of .noli-port/PORT-PLAN.md). The rest of the rules come from Noli's plugin.
 */
export default definePlugin({
  meta: {
    name: "noli-mobile",
  },
  rules: {
    "no-ambiguous-detail-navigation": noAmbiguousDetailNavigation,
    "no-mobile-pull-request-glyph-literals": noMobilePullRequestGlyphLiterals,
    "no-mobile-uniwind-theme-escape-hatches": noMobileUniwindThemeEscapeHatches,
  },
});
