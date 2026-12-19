import { isLocalLoopbackHost } from "@noli/shared/hostClassification";
import { normalizeMarkdownLinkDestination } from "@noli/shared/markdownLinks";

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
