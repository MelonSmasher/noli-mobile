import { describe, expect, it } from "vite-plus/test";

import {
  deriveLayout,
  deriveWorkspacePaneLayout,
  nativeInspectorColumnWidth,
  nativeSidebarColumnWidth,
} from "./layout";

describe("native workspace sizing", () => {
  it.each([
    { width: 669, height: 951, hasHinge: true, nativeWorkspace: true, overlay: true },
    { width: 669, height: 951, hasHinge: false, nativeWorkspace: true, overlay: false },
  ])(
    "overlays only a native unfolded portrait Duo sidebar: %j",
    ({ overlay, nativeWorkspace, ...size }) => {
      const nativeMetrics = {
        ...size,
        horizontalSizeClass: "regular" as const,
        verticalBarEdge: "none" as const,
        safeArea: { top: 24, bottom: 20, left: 0, right: 0 },
        reservedRegions: [],
      };
      const layout = deriveLayout({ ...size, nativeMetrics, nativeWorkspace });
      expect(layout.variant === "medium").toBe(overlay);
      expect(layout.listPaneWidth).toBe(overlay ? 350 : size.width === 951 ? 304 : 280);
      for (const primarySidebarPreferredVisible of [true, false]) {
        expect(
          deriveWorkspacePaneLayout({
            layout,
            viewportWidth: size.width,
            primarySidebarPreferredVisible,
            auxiliaryPanePreferredVisible: false,
          }).contentPaneWidth,
        ).toBe(
          !overlay && primarySidebarPreferredVisible
            ? size.width - (layout.listPaneWidth ?? 0)
            : size.width,
        );
      }
    },
  );

  it.each([
    { width: 600, horizontalSizeClass: "regular" as const, split: true },
    { width: 599, horizontalSizeClass: "regular" as const, split: false },
    { width: 715, horizontalSizeClass: "compact" as const, split: false },
  ])("respects UIKit collapse and native column minimums: %j", ({ split, ...size }) => {
    const nativeMetrics = {
      ...size,
      height: 800,
      verticalBarEdge: "none" as const,
      safeArea: { top: 32, bottom: 20, left: 0, right: 0 },
      reservedRegions: [],
    };
    expect(
      deriveLayout({ ...nativeMetrics, nativeMetrics, nativeWorkspace: true }).usesSplitView,
    ).toBe(split);
  });
});

describe("native columns at large text sizes", () => {
  const ipad = (width: number, height: number) => ({
    width,
    height,
    nativeWorkspace: true,
    nativeMetrics: {
      width,
      height,
      horizontalSizeClass: "regular" as const,
      verticalBarEdge: "none" as const,
      safeArea: { top: 24, bottom: 20, left: 0, right: 0 },
      reservedRegions: [],
    },
  });

  it.each([
    // An 11-inch iPad in portrait, then in landscape, from the default size to AX5.
    { width: 820, height: 1180, fontScale: 1, variant: "expanded", listPaneWidth: 280 },
    { width: 820, height: 1180, fontScale: 1.65, variant: "expanded", listPaneWidth: 462 },
    { width: 820, height: 1180, fontScale: 3.12, variant: "medium", listPaneWidth: 756 },
    { width: 1180, height: 820, fontScale: 1, variant: "expanded", listPaneWidth: 378 },
    { width: 1180, height: 820, fontScale: 2.35, variant: "medium", listPaneWidth: 888 },
    { width: 1180, height: 820, fontScale: 0.82, variant: "expanded", listPaneWidth: 378 },
  ] as const)(
    "widens the sidebar with its text, and floats it once the page would be too narrow: %j",
    ({ width, height, fontScale, variant, listPaneWidth }) => {
      const layout = deriveLayout({ ...ipad(width, height), fontScale });
      expect(layout).toMatchObject({ usesSplitView: true, variant, listPaneWidth });
      expect(nativeSidebarColumnWidth(layout)).toBe(listPaneWidth);
    },
  );

  it.each([
    { width: 669, height: 951 },
    { width: 951, height: 669 },
  ])("leaves a hinged Duo's columns to its own rules: %j", (size) => {
    const duo = {
      ...size,
      nativeWorkspace: true,
      nativeMetrics: { ...ipad(size.width, size.height).nativeMetrics, hasHinge: true },
    };
    expect(deriveLayout({ ...duo, fontScale: 3.12 })).toEqual(deriveLayout(duo));
  });

  it("keeps a widened sidebar beside an inspector only while the page keeps its minimum", () => {
    const layout = deriveLayout({ ...ipad(1376, 1032), fontScale: 1.65 });
    expect(layout).toMatchObject({ variant: "expanded", listPaneWidth: 627 });
    const panes = (nativeInspectorWidth: number) =>
      deriveWorkspacePaneLayout({
        layout,
        viewportWidth: 1376,
        nativeWorkspace: true,
        primarySidebarPreferredVisible: true,
        auxiliaryPanePreferredVisible: true,
        nativeInspectorWidth,
      });
    expect(panes(400)).toMatchObject({ primarySidebarVisible: true, contentPaneWidth: 749 });
    expect(panes(500)).toMatchObject({
      primarySidebarVisible: false,
      primarySidebarSuppressedByAuxiliary: true,
    });
  });

  it("floats a sidebar too wide to tile over the page's full width", () => {
    const layout = deriveLayout({ ...ipad(820, 1180), fontScale: 3.12 });
    expect(
      deriveWorkspacePaneLayout({
        layout,
        viewportWidth: 820,
        nativeWorkspace: true,
        primarySidebarPreferredVisible: true,
        auxiliaryPanePreferredVisible: false,
      }),
    ).toMatchObject({ primarySidebarVisible: true, contentPaneWidth: 820 });
  });

  it("leaves windows without native columns as they are", () => {
    expect(deriveLayout({ width: 820, height: 1180, fontScale: 3.12 })).toEqual(
      deriveLayout({ width: 820, height: 1180 }),
    );
  });
});

describe("width classes", () => {
  it.each([
    { width: 599, height: 900, variant: "compact" },
    { width: 600, height: 900, variant: "medium" },
    { width: 720, height: 900, variant: "expanded" },
    { width: 900, height: 599, variant: "compact" },
  ] as const)("classes a window without native columns by size: %j", ({ variant, ...size }) => {
    expect(deriveLayout(size).variant).toBe(variant);
  });
});

describe("deriveWorkspacePaneLayout", () => {
  it.each([
    { width: 1_194, height: 834, horizontalSafeArea: 0, fraction: 0.4, suppressed: false },
    { width: 1_032, height: 1_376, horizontalSafeArea: 0, fraction: 0.4, suppressed: true },
  ])(
    "steps the sidebar aside for the native inspector only when the page gets too narrow ($width wide)",
    ({ width, height, horizontalSafeArea, fraction, suppressed }) => {
      const layout = deriveLayout({ width, height });
      for (const primarySidebarPreferredVisible of [true, false]) {
        expect(
          deriveWorkspacePaneLayout({
            layout,
            viewportWidth: width,
            horizontalSafeArea,
            nativeWorkspace: true,
            primarySidebarPreferredVisible,
            auxiliaryPanePreferredVisible: true,
            nativeInspectorWidth: nativeInspectorColumnWidth({
              viewportWidth: width,
              horizontalSafeArea,
              fraction,
            }),
          }),
        ).toMatchObject({
          primarySidebarVisible: primarySidebarPreferredVisible && !suppressed,
          primarySidebarSuppressedByAuxiliary: primarySidebarPreferredVisible && suppressed,
          auxiliaryPaneVisible: true,
        });
      }
    },
  );
});
