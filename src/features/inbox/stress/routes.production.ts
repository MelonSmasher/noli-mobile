import type { ExtraRoute } from "../../../navigation/extensions";

/**
 * What a production bundle has in place of ./routes: no stress route. Metro
 * resolves ./routes to this file when APP_VARIANT is production
 * (scripts/lib/metro-variant.cjs), so the stress list and its generated inbox
 * are not in the bundle at all.
 */
export const INBOX_ROUTES = {} satisfies Record<string, ExtraRoute>;
