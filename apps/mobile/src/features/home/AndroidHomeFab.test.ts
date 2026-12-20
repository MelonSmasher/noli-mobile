import { describe, expect, it } from "vite-plus/test";

import { androidHomeFabActive } from "./AndroidHomeFab.shared";

const shown = {
  active: true,
  fabHidden: false,
  suppressed: false,
  sidebar: false,
  floatingTabs: false,
  hasConnections: true,
};

describe("the Android New thread FAB", () => {
  it("shows over an active pane with a connection", () => {
    expect(androidHomeFabActive(shown)).toBe(true);
  });

  it("hides over compact Settings, whose pages hold their own actions", () => {
    expect(androidHomeFabActive({ ...shown, fabHidden: true })).toBe(false);
    expect(androidHomeFabActive({ ...shown, fabHidden: true, floatingTabs: true })).toBe(false);
  });

  it("hides while an overlay holds the bottom slot, or with no machine to start a thread on", () => {
    expect(androidHomeFabActive({ ...shown, suppressed: true })).toBe(false);
    expect(androidHomeFabActive({ ...shown, hasConnections: false })).toBe(false);
    expect(androidHomeFabActive({ ...shown, active: false })).toBe(false);
  });

  it("stays out of a split view's sidebar unless navigation floats", () => {
    expect(androidHomeFabActive({ ...shown, sidebar: true })).toBe(false);
    expect(androidHomeFabActive({ ...shown, sidebar: true, floatingTabs: true })).toBe(true);
  });
});
