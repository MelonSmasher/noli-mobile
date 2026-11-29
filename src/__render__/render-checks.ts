import { Dimensions, Platform, StyleSheet } from "react-native";
import type { JsonElement, JsonNode } from "test-renderer";

import { contrastRatio, over, requireColor, type Rgba } from "../ui/theme/color";
import { TEXT_CONTRAST } from "../ui/theme/roles";

type Node = JsonElement;

/**
 * The portrait phone each platform's render tests lay out at: iPhone 17 Pro
 * and Pixel 6.
 */
export const DEVICE =
  Platform.OS === "ios"
    ? { name: "iPhone 17 Pro", width: 402, height: 874, scale: 3 }
    : { name: "Pixel 6", width: 412, height: 915, scale: 2.625 };

/**
 * Safe-area metrics the render tests lay out with: a notched phone's status
 * bar and home indicator, so full-screen modals and Android cards show the
 * top inset they clear.
 */
export const SAFE_AREA_METRICS = {
  frame: { x: 0, y: 0, width: DEVICE.width, height: DEVICE.height },
  insets: { top: 59, left: 0, right: 0, bottom: 34 },
};

/** Lays the test window out as DEVICE at the given system text scale. */
export function setDevice(fontScale = 1): void {
  const window = { width: DEVICE.width, height: DEVICE.height, scale: DEVICE.scale, fontScale };
  Dimensions.set({ window, screen: window });
}

function textOf(node: JsonNode): string {
  if (typeof node === "string") return node;
  return (node.children ?? []).map(textOf).join("");
}

export interface ContrastFailure {
  readonly text: string;
  readonly ratio: number;
  readonly color: string;
  readonly background: string;
}

/**
 * Walks a rendered tree as the screen composites it: each backgroundColor is
 * flattened over the one beneath, and every visible Text's colour must reach
 * 4.5:1 on what it sits on. Decorative glyphs (aria-hidden) are skipped.
 */
export function contrastFailures(tree: Node | Node[] | null, screen: string): ContrastFailure[] {
  const failures: ContrastFailure[] = [];
  const visit = (node: JsonNode, background: Rgba) => {
    if (typeof node === "string") return;
    const style: { backgroundColor?: unknown; color?: unknown } | undefined = StyleSheet.flatten(
      node.props.style,
    );
    let surface = background;
    if (typeof style?.backgroundColor === "string") {
      surface = over(requireColor(style.backgroundColor, "backgroundColor"), background);
    }
    const hidden = node.props["aria-hidden"] === true;
    if (node.type === "Text" && !hidden && typeof style?.color === "string") {
      const color = over(requireColor(style.color, "color"), surface);
      const ratio = contrastRatio(color, surface);
      if (ratio < TEXT_CONTRAST) {
        failures.push({
          text: textOf(node),
          ratio: Number(ratio.toFixed(2)),
          color: style.color,
          background: `rgb(${Math.round(surface.r)}, ${Math.round(surface.g)}, ${Math.round(surface.b)})`,
        });
      }
    }
    for (const child of node.children ?? []) visit(child, surface);
  };
  const base = requireColor(screen, "screen");
  for (const node of Array.isArray(tree) ? tree : tree ? [tree] : []) visit(node, base);
  return failures;
}

function contains(node: Node, testID: string): boolean {
  if (node.props.testID === testID) return true;
  return (node.children ?? []).some(
    (child) => typeof child !== "string" && contains(child, testID),
  );
}

/**
 * The innermost native screen (header config and content) holding `testID`:
 * the route as it appears, without the routes stacked beneath it.
 */
export function routeSubtree(tree: Node | Node[] | null, testID: string): Node {
  let found: Node | null = null;
  const visit = (node: Node) => {
    // Pushed routes are RNSScreen; formSheets and modals RNSModalScreen.
    if (/^RNS(?:Modal)?Screen$/.test(node.type) && contains(node, testID)) found = node;
    for (const child of node.children ?? []) if (typeof child !== "string") visit(child);
  };
  for (const node of Array.isArray(tree) ? tree : tree ? [tree] : []) visit(node);
  if (!found) throw new Error(`no screen contains ${testID}`);
  return found;
}

/**
 * Props that differ between identical renders: React Navigation's random
 * screen keys and Reanimated's in-flight animation objects under Jest.
 */
const VOLATILE_PROPS = new Set(["screenId", "jestAnimatedStyle"]);

/** A copy of the tree without volatile props, so baselines only change with the UI. */
export function stable(node: Node): Node {
  const props = Object.fromEntries(
    Object.entries(node.props).filter(([key]) => !VOLATILE_PROPS.has(key)),
  );
  return {
    ...node,
    props,
    children: (node.children ?? []).map((child) =>
      typeof child === "string" ? child : stable(child),
    ),
  };
}
