import { isLocalLoopbackHost } from "@noli/shared/hostClassification";
import { normalizeMarkdownLinkDestination } from "@noli/shared/markdownLinks";
import type { XmlAST } from "react-native-svg";

import type { MarkdownImageSourceResolver } from "../native/SelectableMarkdownText.types";

import { normalizeNativeMarkdownUrl } from "./markdownLinks";

/**
 * The URL, when loading this media would ask a host other than a paired machine, which the phone
 * reaches on loopback. Such an image is also a tracking beacon, so it shows as its link instead
 * (section 10.1 of .noli-port/PORT-PLAN.md).
 */
export function thirdPartyMediaUrl(uri: string): URL | null {
  try {
    const url = new URL(normalizeNativeMarkdownUrl(normalizeMarkdownLinkDestination(uri)));
    return (url.protocol === "http:" || url.protocol === "https:") &&
      !isLocalLoopbackHost(url.hostname)
      ? url
      : null;
  } catch {
    return null;
  }
}

export const isThirdPartyMediaUrl = (uri: string): boolean => thirdPartyMediaUrl(uri) !== null;

/**
 * For native Markdown: a third-party image gets an empty source, which keeps its placeholder and
 * never requests the URL. `null` leaves any other image to the renderer's own loading.
 */
export function withoutThirdPartyImages(
  resolve: MarkdownImageSourceResolver | undefined,
): MarkdownImageSourceResolver {
  return (image) =>
    isThirdPartyMediaUrl(image.href) ? { uri: "" } : resolve ? resolve(image) : null;
}

/** An SVG can embed images by URL; one from a third-party host would load as it renders. */
export function withoutThirdPartySvgReferences(node: XmlAST): XmlAST {
  node.children = node.children.flatMap((child): (XmlAST | string)[] =>
    typeof child === "string"
      ? [child]
      : Object.entries(child.props).some(
            ([name, value]) =>
              /href$/i.test(name) && typeof value === "string" && isThirdPartyMediaUrl(value),
          )
        ? []
        : [withoutThirdPartySvgReferences(child)],
  );
  return node;
}
