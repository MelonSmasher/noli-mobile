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

  it("is used by every component that renders a react-native-webview", () => {
    const root = NodePath.resolve(import.meta.dirname, "..");
    const files = NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
      (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file),
    );
    const users = files.filter((file) =>
      NodeFS.readFileSync(NodePath.join(root, file), "utf8").includes(
        'from "react-native-webview"',
      ),
    );
    expect(users.length).toBeGreaterThan(0);
    for (const file of users) {
      const source = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
      const webViews = source.match(/^\s*<WebView\b/gm)?.length ?? 0;
      expect({ file, spreads: source.match(/\{\.\.\.NOLI_WEB_VIEW\}/g)?.length ?? 0 }).toEqual({
        file,
        spreads: webViews,
      });
      expect({ file, sessions: source.match(/<WebViewSession>/g)?.length ?? 0 }).toEqual({
        file,
        sessions: webViews,
      });
    }
  });
});
