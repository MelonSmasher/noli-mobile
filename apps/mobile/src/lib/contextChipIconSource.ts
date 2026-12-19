import type { ContextChipIconRef } from "./composerChipPresentation";
import { CONTEXT_CHIP_ICON_SOURCES, PROVIDER_CHIP_ICONS } from "./contextChipIcons.generated";
import { markdownFileIconSource, markdownIconAssetUri } from "./markdownFileIcons";
import { isThirdPartyMediaUrl } from "./thirdPartyMedia";

export function contextChipIconSource(icon: ContextChipIconRef) {
  return icon.kind === "chip"
    ? CONTEXT_CHIP_ICON_SOURCES[icon.name]
    : markdownFileIconSource(icon.name);
}

export function contextChipIconUri(icon: ContextChipIconRef): string | null {
  return markdownIconAssetUri(contextChipIconSource(icon)) ?? null;
}

// ACP registry icons are SVG, which native chips cannot decode. A third-party host's image would
// be a request from the phone (section 10.1 of .noli-port/PORT-PLAN.md), so only inline ones load.
const isRasterIconUrl = (url: string | undefined): url is string =>
  url !== undefined && url !== "" && !/\.svg(?:$|[?#])/iu.test(url) && !isThirdPartyMediaUrl(url);

/** A provider's own raster image, else its bundled logo, else a generic glyph; colored logos carry an accent. */
export function modelChipIcon(model: {
  readonly driver: string;
  readonly iconUrl?: string | undefined;
}): (typeof PROVIDER_CHIP_ICONS)[string] {
  if (isRasterIconUrl(model.iconUrl)) return { source: { uri: model.iconUrl }, tintsIcon: false };
  return (
    PROVIDER_CHIP_ICONS[model.driver] ?? { source: CONTEXT_CHIP_ICON_SOURCES.bot, tintsIcon: true }
  );
}

export function modelChipIconUri(model: Parameters<typeof modelChipIcon>[0]): string | null {
  return markdownIconAssetUri(modelChipIcon(model).source) ?? null;
}
