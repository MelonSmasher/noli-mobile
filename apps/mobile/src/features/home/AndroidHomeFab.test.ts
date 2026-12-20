import { describe, expect, it } from "vite-plus/test";

import {
  androidHomeFabActive,
  androidSettingsHidesFab,
  androidWorkspaceChrome,
} from "./AndroidHomeFab.shared";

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

describe("how the Android workspace frames a page", () => {
  const page = { compactSettings: false, splitView: false, workspacePage: false };
  // Open Settings is a workspace page; compact means no split view.
  const compactSettings = { compactSettings: true, splitView: false, workspacePage: true };

  it("frames compact Settings under bottom navigation: no FAB, no bottom inset", () => {
    expect(androidWorkspaceChrome({ ...compactSettings, floatingTabs: false })).toEqual({
      fabLayout: true,
      fabHidden: true,
      reserveSafeAreaBottom: true,
      contentBottomInset: "none",
      navigation: "bottom",
      navigationFillsWidth: true,
    });
  });

  it("frames compact Settings under floating navigation: the FAB, and the safe-area inset", () => {
    expect(androidWorkspaceChrome({ ...compactSettings, floatingTabs: true })).toEqual({
      fabLayout: true,
      fabHidden: false,
      reserveSafeAreaBottom: true,
      contentBottomInset: "safe-area",
      navigation: "floating",
      navigationFillsWidth: true,
    });
  });

  it("frames a split view's workspace page in either navigation, with the FAB", () => {
    const workspace = { ...page, splitView: true, workspacePage: true };
    for (const floatingTabs of [false, true]) {
      expect(androidWorkspaceChrome({ ...workspace, floatingTabs })).toEqual({
        fabLayout: true,
        fabHidden: false,
        reserveSafeAreaBottom: true,
        contentBottomInset: "safe-area",
        navigation: floatingTabs ? "floating" : null,
        navigationFillsWidth: false,
      });
    }
  });

  it("leaves any other page unframed", () => {
    for (const floatingTabs of [false, true]) {
      for (const shape of [page, { ...page, splitView: true }, { ...page, workspacePage: true }]) {
        expect(androidWorkspaceChrome({ ...shape, floatingTabs })).toEqual({
          fabLayout: false,
          fabHidden: false,
          reserveSafeAreaBottom: false,
          contentBottomInset: "safe-area",
          navigation: null,
          navigationFillsWidth: false,
        });
      }
    }
  });
});
