import type { ExtraRoute } from "../../../navigation/extensions";

/**
 * What a production bundle has in place of ./routes: no stress route. Metro
 * resolves ./routes to this file when APP_VARIANT is production
 * (scripts/lib/metro-variant.cjs), so the stress screen, its synthetic conversation and
 * the frame meter's JavaScript are not in the bundle at all.
 */
export const TIMELINE_ROUTES = {} satisfies Record<string, ExtraRoute>;
