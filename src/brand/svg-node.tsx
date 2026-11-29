import type { SvgNode, SvgTag } from "@melonsmasher/noli-presentation/brand";
import { createElement, type ReactElement } from "react";
import {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Mask,
  Path,
  Rect,
  Stop,
} from "react-native-svg";

/**
 * Renders the presentation package's SVG data (`SvgNode`) with
 * react-native-svg. Attribute text is passed through unchanged (react-native-svg
 * accepts SVG number and transform strings), so the drawn geometry is the
 * package's, byte for byte. A nested `<svg>` becomes a group; callers own the
 * outer `<Svg>` and its viewBox.
 */

const COMPONENTS = {
  svg: G,
  g: G,
  defs: Defs,
  mask: Mask,
  clipPath: ClipPath,
  linearGradient: LinearGradient,
  stop: Stop,
  path: Path,
  circle: Circle,
  ellipse: Ellipse,
  rect: Rect,
} satisfies Record<SvgTag, unknown>;

export interface RenderOptions {
  /** Prefix for `id` attributes and their `url(#…)` references, unique per drawing. */
  readonly idPrefix: string;
  /**
   * Paint every visible fill and stroke in this colour, as desktop's CSS mask
   * rendering does for provider marks: the artwork's own colours only shape
   * the alpha. Mask contents keep their luminance colours.
   */
  readonly monochrome?: string;
}

const URL_REFERENCE = /url\(#([^)]+)\)/g;

function renderProps(
  node: SvgNode,
  options: RenderOptions,
  inMask: boolean,
): Record<string, string> {
  const props: Record<string, string> = {};
  for (const [attribute, value] of Object.entries(node.attrs)) {
    // The outer <Svg> carries the viewBox; react-native-svg has no xmlns.
    if (attribute === "xmlns" || (node.tag === "svg" && attribute === "viewBox")) continue;
    let text = value.replace(URL_REFERENCE, (_, id: string) => `url(#${options.idPrefix}${id})`);
    if (attribute === "id") text = `${options.idPrefix}${value}`;
    if (
      options.monochrome &&
      !inMask &&
      (attribute === "fill" || attribute === "stroke") &&
      value !== "none"
    ) {
      text = options.monochrome;
    }
    // SVG attribute names → react-native-svg props (`fill-rule` → `fillRule`).
    props[attribute.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = text;
  }
  return props;
}

export function renderSvgNode(
  node: SvgNode,
  options: RenderOptions,
  key?: string | number,
  inMask = false,
): ReactElement {
  const masked = inMask || node.tag === "mask";
  const children = node.children?.map((child, index) =>
    renderSvgNode(child, options, index, masked),
  );
  return createElement(
    COMPONENTS[node.tag] as never,
    { key, ...renderProps(node, options, masked) },
    ...(children ?? []),
  );
}

/** react-native-svg ids are plain names; React's `useId` adds colons. */
export function svgIdPrefix(reactId: string): string {
  return `n${reactId.replace(/[^A-Za-z0-9]/g, "")}-`;
}
