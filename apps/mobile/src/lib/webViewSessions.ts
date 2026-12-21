/**
 * Counts the WebViews on screen, and clears what they share once the last one closes (on Android,
 * the default profile's cache, web storage and cookies; section 9.3 of .noli-port/PORT-PLAN.md).
 * Clearing under a WebView still open would sign its page out mid-use, so the clear waits a turn:
 * a keyed remount closes the old WebView and opens the new one in the same commit.
 */
export function createWebViewSessions(
  clear: () => Promise<void>,
  warn: (message: string, cause: unknown) => void,
  later: (run: () => void) => void = (run) => setTimeout(run, 0),
) {
  let open = 0;
  // One clear per turn: closing, opening and closing again before it runs queues no second one.
  let scheduled = false;
  return {
    /** A WebView opened; the returned function closes it, once. */
    opened(): () => void {
      open += 1;
      let closed = false;
      return () => {
        if (closed) return;
        closed = true;
        open -= 1;
        if (open > 0 || scheduled) return;
        scheduled = true;
        later(() => {
          scheduled = false;
          if (open > 0) return;
          clear().catch((cause: unknown) => warn("[webview] could not clear", cause));
        });
      };
    },
    open: () => open,
  };
}
