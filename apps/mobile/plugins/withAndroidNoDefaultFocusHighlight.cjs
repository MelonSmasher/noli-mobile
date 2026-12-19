const { withAndroidStyles } = require("expo/config-plugins");

// Noli draws one focus mark itself (a 2px dotted rectangle, src/components/ui/FocusMark.tsx), so
// Android's own highlight on focused views is turned off.
module.exports = function withAndroidNoDefaultFocusHighlight(config) {
  return withAndroidStyles(config, (config) => {
    const appTheme = config.modResults.resources.style?.find(
      (style) => style.$?.name === "AppTheme",
    );
    if (!appTheme) {
      throw new Error("withAndroidNoDefaultFocusHighlight: AppTheme is missing from styles.xml.");
    }
    appTheme.item ??= [];
    const name = "android:defaultFocusHighlightEnabled";
    const existing = appTheme.item.find((item) => item.$?.name === name);
    if (existing) existing._ = "false";
    else appTheme.item.push({ $: { name }, _: "false" });
    return config;
  });
};
