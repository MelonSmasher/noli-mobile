import { AppState } from "react-native";

/**
 * Foreground/background transitions from React Native's `AppState`: the
 * data layer writes pending cache and draft changes as soon as the app
 * leaves the foreground (iOS may suspend it moments later) instead of
 * waiting out the sliding queue, closes its streams, and reconciles and
 * resumes them when it comes back. `inactive` (a system sheet, the app
 * switcher) counts as leaving.
 */
export const appStateLifecycle = {
  subscribe(listener: (active: boolean) => void): () => void {
    const subscription = AppState.addEventListener("change", (state) =>
      listener(state === "active"),
    );
    return () => subscription.remove();
  },
};
