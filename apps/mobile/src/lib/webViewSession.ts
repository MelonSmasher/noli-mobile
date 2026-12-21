import { useEffect } from "react";
import { AppState, Platform } from "react-native";

import { createWebViewSessions } from "./webViewSessions";

/**
 * Every react-native-webview in the app spreads these: a non-persistent data store on iOS, so a
 * page's cache, cookies and storage never reach disk; no cache reads on Android, where
 * useWebViewSession and launches clear what Chromium writes (section 9.3).
 */
export const NOLI_WEB_VIEW = { incognito: true, cacheEnabled: false } as const;

const clearWebViewData = () =>
  Platform.OS === "android"
    ? (require("../../modules/noli-storage") as typeof import("../../modules/noli-storage"))
        .noliStorage()
        .clearWebViewData()
    : Promise.resolve();
const warn = (message: string, cause: unknown) => console.warn(message, cause);
const sessions = createWebViewSessions(clearWebViewData, warn);

/**
 * Once a WebView has opened in this process, each move to the background clears their shared data
 * too (Android), open or not: a page's data isn't left on disk while the app isn't in use.
 */
let clearsOnBackground = false;
function clearOnBackground(): void {
  if (clearsOnBackground) return;
  clearsOnBackground = true;
  AppState.addEventListener("change", (state) => {
    if (state === "background") {
      clearWebViewData().catch((cause: unknown) => warn("[webview] could not clear", cause));
    }
  });
}

/** Called by every component that renders a WebView: clears their shared data after the last. */
export function useWebViewSession(): void {
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- registers the WebView's lifetime so its shared data is cleared after the last one closes and on each move to the background
  useEffect(() => {
    clearOnBackground();
    return sessions.opened();
  }, []);
}
