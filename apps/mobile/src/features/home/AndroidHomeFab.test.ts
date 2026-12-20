import { describe, expect, it } from "vite-plus/test";

import { androidHomeFabActive, androidSettingsHidesFab } from "./AndroidHomeFab.shared";

const shown = {
  active: true,
  fabHidden: false,
  suppressed: false,
  sidebar: false,
  floatingTabs: false,
  hasConnections: true,
};

describe("compact Settings and the New thread FAB", () => {
  it("hides it under bottom navigation, where it covered the pages' own controls", () => {
    expect(androidSettingsHidesFab({ compactSettings: true, floatingTabs: false })).toBe(true);
  });

  it("keeps it in floating navigation, whose row it belongs to and whose insets clear it", () => {
    expect(androidSettingsHidesFab({ compactSettings: true, floatingTabs: true })).toBe(false);
  });

  it("leaves every other page alone", () => {
    expect(androidSettingsHidesFab({ compactSettings: false, floatingTabs: false })).toBe(false);
    expect(androidSettingsHidesFab({ compactSettings: false, floatingTabs: true })).toBe(false);
  });
});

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
