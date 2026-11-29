import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import type { ComponentType } from "react";

import { BRAND_ROUTES } from "../brand/gallery/routes";
import { CHANGES_ROUTES } from "../features/changes/stress/routes";
import { TIMELINE_ROUTES } from "../features/conversation/stress/routes";
import { INBOX_ROUTES } from "../features/inbox/stress/routes";

/** A route another feature adds to the Settings stack; About lists it as a row. */
export interface ExtraRoute {
  readonly title: string;
  readonly screen: ComponentType;
  /** False leaves the route out of this build (e.g. development-only galleries). */
  readonly enabled?: boolean;
  /** Header options beyond the title, e.g. a screen that mirrors a route with GLASS_HEADER. */
  readonly options?: NativeStackNavigationOptions;
  /**
   * Query params a `settings/<name>` link may carry (links
   * are parsed strictly). Values are short words: letters, digits, spaces
   * and `._~:-`.
   */
  readonly linkParams?: readonly string[];
}

/**
 * The one registration point for feature routes outside the screen map, such
 * as the brand gallery. Add one line per route; the Settings
 * stack registers it at `settings/<name>` and About links to it.
 */
export const EXTRA_ROUTES = {
  ...BRAND_ROUTES,
  ...TIMELINE_ROUTES,
  ...INBOX_ROUTES,
  ...CHANGES_ROUTES,
} satisfies Record<string, ExtraRoute>;
