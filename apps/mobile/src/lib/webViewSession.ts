import { useEffect, type ReactNode } from "react";
import { AppState, Platform } from "react-native";

import { createWebViewSessions } from "./webViewSessions";

/**
 * Every react-native-webview in the app spreads these: a non-persistent data store on iOS, so a
 * page's cache, cookies and storage never reach disk; no cache reads on Android, where
 * WebViewSession and launches clear what Chromium writes (section 9.3). Not `incognito` on
 * Android: it removes every cookie at each mount, under WebViews already open.
 */
export const NOLI_WEB_VIEW = { incognito: Platform.OS === "ios", cacheEnabled: false } as const;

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

/**
 * Wraps every react-native-webview, so it mounts and unmounts with the WebView itself (not with the
 * screen around it, which can swap the WebView for a notice): their shared data is cleared once
 * the last closes, and on each move to the background.
 */
export function WebViewSession(props: { readonly children: ReactNode }): ReactNode {
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- registers the WebView's lifetime so its shared data is cleared after the last one closes and on each move to the background
  useEffect(() => {
    clearOnBackground();
    return sessions.opened();
  }, []);
  return props.children;
}
