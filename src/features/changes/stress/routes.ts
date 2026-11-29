import { readBuildInfo } from "../../../build-info";
import type { ExtraRoute } from "../../../navigation/extensions";
import { ChangesStressScreen } from "./ChangesStressScreen";

/**
 * The Changes stress screen exists in development and preview builds;
 * production builds resolve ./routes.production.ts instead
 * (scripts/lib/metro-variant.cjs), so its synthetic diff isn't in the bundle.
 */
const variant = readBuildInfo().variant;
const enabled = variant === "development" || variant === "preview";

export const CHANGES_ROUTES = {
  ChangesStress: {
    title: "Changes stress",
    screen: ChangesStressScreen,
    enabled,
    linkParams: ["jump"],
  },
} satisfies Record<string, ExtraRoute>;
