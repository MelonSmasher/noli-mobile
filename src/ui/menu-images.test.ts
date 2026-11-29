import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { compileModsAsync, type ConfigPlugin } from "expo/config-plugins";

import { MENU_IMAGES } from "./menu-images";

// The prebuild plugin that writes these images (CommonJS, read by Expo).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withMenuIcons.cjs") as {
  MENU_ICONS: readonly string[];
  PREFIX: string;
  loadIcons: () => {
    ICONS: Record<string, { tag: string; attrs: Record<string, string> }[]>;
    ICON_VIEWBOX: string;
  };
  menuIconSvg: (nodes: unknown, viewBox: string) => string;
  menuIconVector: (nodes: unknown, viewBox: string) => string;
  pathData: (node: { tag: string; attrs: Record<string, string> }) => string;
};

describe("native menu images", () => {
  it("names exactly the images the prebuild plugin generates", () => {
    expect([...new Set(Object.values(MENU_IMAGES))].sort()).toEqual(
      plugin.MENU_ICONS.map((name) => `${plugin.PREFIX}${name}`).sort(),
    );
  });

  it("draws each icon from the pinned presentation artwork, path for path", () => {
    const { ICONS, ICON_VIEWBOX } = plugin.loadIcons();
    for (const name of plugin.MENU_ICONS) {
      const nodes = ICONS[name]!;
      const svg = plugin.menuIconSvg(nodes, ICON_VIEWBOX);
      const vector = plugin.menuIconVector(nodes, ICON_VIEWBOX);
      expect(svg).toContain(`viewBox="${ICON_VIEWBOX}"`);
      expect(vector).toContain('android:viewportWidth="16"');
      for (const node of nodes) {
        const d = plugin.pathData(node);
        expect(svg).toContain(`d="${d}"`);
        expect(vector).toContain(`android:pathData="${d}"`);
      }
      expect(svg.match(/<path /g)).toHaveLength(nodes.length);
      expect(vector.match(/<path/g)).toHaveLength(nodes.length);
    }
  });

  it("has artwork for every generated icon, the radio's from the presentation package", () => {
    const { ICONS } = plugin.loadIcons();
    for (const name of plugin.MENU_ICONS) expect(ICONS[name]?.length).toBeGreaterThan(0);
    // Desktop's rail radio: aerial and grille, body, speaker.
    expect(ICONS.radio!.map((node) => node.tag)).toEqual(["path", "rect", "circle"]);
  });

  it("draws the ghost's eyes as solid dots, on both platforms", () => {
    const { ICONS, ICON_VIEWBOX } = plugin.loadIcons();
    const ghost = ICONS.ghost!;
    const eyes = ghost.filter((node) => node.attrs.fill === "currentColor");
    expect(eyes).toHaveLength(2);
    const svg = plugin.menuIconSvg(ghost, ICON_VIEWBOX);
    const vector = plugin.menuIconVector(ghost, ICON_VIEWBOX);
    for (const eye of eyes) {
      const d = plugin.pathData(eye);
      expect(svg).toContain(`<path d="${d}" fill="#000000" stroke="none"/>`);
      const element = vector.slice(vector.indexOf(`android:pathData="${d}"`)).split("/>")[0]!;
      expect(element).toContain('android:fillColor="?android:attr/textColorPrimary"');
      expect(element).not.toContain("android:strokeColor");
    }
    // The outline stays a stroke.
    expect(svg).toContain(`<path d="${plugin.pathData(ghost[0]!)}"/>`);
  });

  it("keeps every element without its own paint a plain 1.3 stroke", () => {
    const { ICONS, ICON_VIEWBOX } = plugin.loadIcons();
    for (const name of ["search", "terminal", "brain", "radio", "gitlab", "github", "tasks"]) {
      const nodes = ICONS[name]!;
      expect(
        nodes.every((node) => node.attrs.fill === undefined && node.attrs.stroke === undefined),
      ).toBe(true);
      const svg = plugin.menuIconSvg(nodes, ICON_VIEWBOX);
      const vector = plugin.menuIconVector(nodes, ICON_VIEWBOX);
      for (const node of nodes) expect(svg).toContain(`<path d="${plugin.pathData(node)}"/>`);
      expect(vector.match(/android:fillColor="#00000000"/g)).toHaveLength(nodes.length);
      expect(vector.match(/android:strokeWidth="1.3"/g)).toHaveLength(nodes.length);
    }
  });

  it("turns a rounded rect into a closed path through its corners", () => {
    // The tasks clipboard: x 3.25, y 2.5, 9.5 × 12, radius 1.5.
    expect(
      plugin.pathData({
        tag: "rect",
        attrs: { x: "3.25", y: "2.5", width: "9.5", height: "12", rx: "1.5" },
      }),
    ).toBe(
      "M4.75 2.5h6.5a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1 -1.5 1.5h-6.5a1.5 1.5 0 0 1 -1.5 -1.5v-9a1.5 1.5 0 0 1 1.5 -1.5z",
    );
  });

  it("refuses an element it cannot draw", () => {
    expect(() => plugin.pathData({ tag: "text", attrs: {} })).toThrow(/unsupported <text>/);
  });

  it("writes the iOS image sets and Android drawables at prebuild", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "menu-icons-"));
    try {
      const withMenuIcons = plugin as unknown as ConfigPlugin;
      for (const platform of ["ios", "android"] as const) {
        const config = withMenuIcons({
          name: "Noli",
          slug: "noli",
          _internal: { projectRoot: root },
        } as never);
        await compileModsAsync(config, {
          projectRoot: root,
          platforms: [platform],
          introspect: false,
          assertMissingModProviders: false,
        });
      }
      const ios = path.join(root, "ios", "Noli", "Images.xcassets", "noli_menu_gitlab.imageset");
      expect(JSON.parse(readFileSync(path.join(ios, "Contents.json"), "utf8")).properties).toEqual({
        "preserves-vector-representation": true,
        "template-rendering-intent": "template",
      });
      expect(readFileSync(path.join(ios, "icon.svg"), "utf8")).toContain("<svg");
      const drawable = path.join(root, "android/app/src/main/res/drawable/noli_menu_tasks.xml");
      expect(readFileSync(drawable, "utf8")).toContain("<vector");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
