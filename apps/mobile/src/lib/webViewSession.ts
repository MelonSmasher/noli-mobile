import { useEffect, type ReactNode } from "react";
import { Platform } from "react-native";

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
 * Once a WebView has opened in this process, Android clears their shared data too each time the
 * app really leaves the foreground, decided natively: React Native's "background" also fires while
 * a WebView's file picker, a permission prompt or the share sheet covers the app.
 */
let clearsOnBackground = false;
function clearOnBackground(): void {
  if (clearsOnBackground || Platform.OS !== "android") return;
  clearsOnBackground = true;
  // A registration that failed is tried again by the next WebView.
  const failed = (cause: unknown) => {
    clearsOnBackground = false;
    warn("[webview] could not watch for the background", cause);
  };
  try {
    (require("../../modules/noli-storage") as typeof import("../../modules/noli-storage"))
      .noliStorage()
      .clearWebViewDataOnBackground()
      .catch(failed);
  } catch (cause) {
    failed(cause);
  }
}

/**
 * Wraps every react-native-webview, so it mounts and unmounts with the WebView itself (not with the
 * screen around it, which can swap the WebView for a notice): their shared data is cleared once
 * the last closes, and on each move to the background. Never under `<Activity mode="hidden">`:
 * hiding unmounts its effects while the native WebView lives on, so data would be cleared under it.
 */
export function WebViewSession(props: { readonly children: ReactNode }): ReactNode {
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- registers the WebView's lifetime so its shared data is cleared after the last one closes and on each move to the background
  useEffect(() => {
    clearOnBackground();
    return sessions.opened();
  }, []);
  return props.children;
}
