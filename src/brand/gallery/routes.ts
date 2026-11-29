import { readBuildInfo } from "../../build-info";
import type { ExtraRoute } from "../../navigation/extensions";
import { BrandGalleryScreen } from "./BrandGalleryScreen";
import { BrandStressScreen } from "./BrandStressScreen";

/** The brand gallery and its stress list exist only in development builds. */
const enabled = readBuildInfo().variant === "development";

/**
 * Registered in the Settings stack and listed under Settings → About; other
 * variants register neither route, so the screens cannot be reached at all.
 */
export const BRAND_ROUTES = {
  BrandGallery: {
    title: "Brand",
    screen: BrandGalleryScreen,
    enabled,
    linkParams: ["section"],
  },
  BrandStress: { title: "Brand stress list", screen: BrandStressScreen, enabled },
} satisfies Record<string, ExtraRoute>;
