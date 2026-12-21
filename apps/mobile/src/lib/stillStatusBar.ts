/**
 * The status bar's content over a still screen (StillScreen.tsx): dark icons on its light canvas,
 * light ones on its dark canvas. The app's own status bar handling hasn't loaded there yet.
 */
export function stillStatusBarStyle(dark: boolean): "light-content" | "dark-content" {
  return dark ? "light-content" : "dark-content";
}
