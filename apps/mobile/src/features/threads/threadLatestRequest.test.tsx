import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import {
  linkedThreadKey,
  requestThreadLatest,
  useThreadLatestRequest,
} from "./threadLatestRequest";

function Screen(props: { readonly threadKey: string; readonly onRequest: () => void }) {
  useThreadLatestRequest(props.threadKey, props.onRequest);
  return null;
}

let root: Root | null = null;
function mount(threadKey: string, onRequest: () => void) {
  root = createRoot(document.createElement("div"));
  act(() => root!.render(<Screen threadKey={threadKey} onRequest={onRequest} />));
}

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe("a link to the thread on screen", () => {
  it("asks that thread's screen to show its newest activity, once per link", () => {
    const onRequest = vi.fn();
    mount("env:on-screen", onRequest);
    act(() => requestThreadLatest("env:on-screen"));
    expect(onRequest).toHaveBeenCalledTimes(1);
    act(() => requestThreadLatest("env:on-screen"));
    expect(onRequest).toHaveBeenCalledTimes(2);
  });

  it("leaves another thread's screen where its reader is", () => {
    const onRequest = vi.fn();
    mount("env:reading", onRequest);
    act(() => requestThreadLatest("env:other"));
    expect(onRequest).not.toHaveBeenCalled();
  });

  it("doesn't replay a link when the thread's screen opens again", () => {
    const first = vi.fn();
    mount("env:reopened", first);
    act(() => requestThreadLatest("env:reopened"));
    expect(first).toHaveBeenCalledTimes(1);
    act(() => root?.unmount());
    const second = vi.fn();
    mount("env:reopened", second);
    expect(second).not.toHaveBeenCalled();
  });

  it("doesn't act on an earlier link when the same screen turns to the linked thread", () => {
    const onRequest = vi.fn();
    mount("env:first", onRequest);
    act(() => requestThreadLatest("env:second"));
    act(() => root!.render(<Screen threadKey="env:second" onRequest={onRequest} />));
    expect(onRequest).not.toHaveBeenCalled();
  });

  it("doesn't act on a link from before the screen opened, which opened it at its end", () => {
    act(() => requestThreadLatest("env:opened-by-link"));
    const onRequest = vi.fn();
    mount("env:opened-by-link", onRequest);
    expect(onRequest).not.toHaveBeenCalled();
  });
});

describe("which links ask a thread for its newest activity", () => {
  it("is a thread link that names its machine and thread", () => {
    expect(
      linkedThreadKey({ name: "Thread", params: { environmentId: "env", threadId: "t1" } }),
    ).toBe("env:t1");
  });

  it("isn't a thread link without them (a new draft), or a pull request or issue link", () => {
    expect(linkedThreadKey({ name: "Thread", params: {} })).toBeNull();
    expect(linkedThreadKey({ name: "Thread" })).toBeNull();
    expect(
      linkedThreadKey({ name: "Thread", params: { environmentId: " ", threadId: "t1" } }),
    ).toBeNull();
    expect(
      linkedThreadKey({ name: "Thread", params: { environmentId: ["env"], threadId: "t1" } }),
    ).toBeNull();
    expect(
      linkedThreadKey({ name: "PullRequest", params: { environmentId: "env", threadId: "t1" } }),
    ).toBeNull();
  });
});
