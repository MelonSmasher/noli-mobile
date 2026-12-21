/**
 * Counts the WebViews on screen, and clears what they share once the last one closes (on Android,
 * the default profile's cache, web storage and cookies; section 9.3 of .noli-port/PORT-PLAN.md).
 * Clearing under a WebView still open would sign its page out mid-use.
 */
export function createWebViewSessions(
  clear: () => Promise<void>,
  warn: (message: string, cause: unknown) => void,
) {
  let open = 0;
  return {
    /** A WebView opened; the returned function closes it, once. */
    opened(): () => void {
      open += 1;
      let closed = false;
      return () => {
        if (closed) return;
        closed = true;
        open -= 1;
        if (open === 0) clear().catch((cause: unknown) => warn("[webview] could not clear", cause));
      };
    },
    open: () => open,
  };
}
