import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { createWebViewSessions } from "./webViewSessions";

describe("WebView sessions", () => {
  it("clears once the last WebView closes, never under one still open", async () => {
    let clears = 0;
    const turns: Array<() => void> = [];
    const sessions = createWebViewSessions(
      async () => {
        clears += 1;
      },
      () => undefined,
      (run) => turns.push(run),
    );
    const first = sessions.opened();
    const second = sessions.opened();
    first();
    first();
    expect(turns).toEqual([]);
    second();
    expect(sessions.open()).toBe(0);
    turns.shift()?.();
    await Promise.resolve();
    expect(clears).toBe(1);
  });

  it("doesn't clear under a WebView that opened in the same turn (a keyed remount)", () => {
    let clears = 0;
    const turns: Array<() => void> = [];
    const sessions = createWebViewSessions(
      async () => {
        clears += 1;
      },
      () => undefined,
      (run) => turns.push(run),
    );
    sessions.opened()();
    const remounted = sessions.opened();
    turns.shift()?.();
    expect(clears).toBe(0);
    remounted();
    turns.shift()?.();
    expect(clears).toBe(1);
  });

  it("clears once for WebViews opened and closed twice in one turn, and again after it", () => {
    let clears = 0;
    const turns: Array<() => void> = [];
    const sessions = createWebViewSessions(
      async () => {
        clears += 1;
      },
      () => undefined,
      (run) => turns.push(run),
    );
    sessions.opened()();
    sessions.opened()();
    expect(turns).toHaveLength(1);
    turns.shift()?.();
    expect(clears).toBe(1);
    // The next close, after that turn, clears again.
    sessions.opened()();
    expect(turns).toHaveLength(1);
    turns.shift()?.();
    expect(clears).toBe(2);
  });

  it("warns when clearing fails", async () => {
    let reported!: (message: string) => void;
    const warned = new Promise<string>((resolve) => {
      reported = resolve;
    });
    const sessions = createWebViewSessions(
      async () => {
        throw new Error("no WebView");
      },
      reported,
      (run) => run(),
    );
    sessions.opened()();
    expect(await warned).toBe("[webview] could not clear");
  });

  it("wraps every react-native-webview in the app in a WebViewSession, with NOLI_WEB_VIEW", () => {
    const app = NodePath.resolve(import.meta.dirname, "../..");
    const files = ["src", "modules"].flatMap((folder) =>
      NodeFS.readdirSync(NodePath.join(app, folder), { recursive: true, encoding: "utf8" })
        .filter((file) => !file.split(NodePath.sep).includes("node_modules"))
        .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
        .map((file) => NodePath.join(folder, file)),
    );
    const users = files.filter((file) =>
      /["']react-native-webview["']/.test(NodeFS.readFileSync(NodePath.join(app, file), "utf8")),
    );
    expect(users.length).toBeGreaterThan(0);
    for (const file of users) {
      const source = NodeFS.readFileSync(NodePath.join(app, file), "utf8");
      // Elements only: `useRef<WebView<object>>` is a type argument.
      // Imported as `WebView`, never renamed, so every element is found by that name.
      expect({ file, renamed: /\bWebView\s+as\s+\w/.test(source) }).toEqual({
        file,
        renamed: false,
      });
      const webViews = [...source.matchAll(/(?<=^|[\s(>{?:&|[,=])<WebView\b/gm)];
      expect({ file, spreads: source.match(/\{\.\.\.NOLI_WEB_VIEW\}/g)?.length ?? 0 }).toEqual({
        file,
        spreads: webViews.length,
      });
      // Each <WebView sits inside a <WebViewSession> that hasn't closed before it. Textual: it can't
      // tell that the session mounts with the WebView itself, as webViewSession.ts requires.
      for (const webView of webViews) {
        const before = source.slice(0, webView.index);
        const opened = before.lastIndexOf("<WebViewSession>");
        const closed = before.lastIndexOf("</WebViewSession>");
        expect({ file, at: webView.index, inSession: opened > closed }).toEqual({
          file,
          at: webView.index,
          inSession: true,
        });
      }
    }
  });
});
