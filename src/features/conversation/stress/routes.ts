import { readBuildInfo } from "../../../build-info";
import type { ExtraRoute } from "../../../navigation/extensions";
import { GLASS_HEADER } from "../../../navigation/options";
import { TimelineStressScreen } from "./TimelineStressScreen";

/**
 * The timeline stress screen exists in development builds and in preview
 * builds (release JavaScript, which is what perf numbers must come from);
 * production builds register no route, so its synthetic conversation cannot
 * be reached there.
 */
const variant = readBuildInfo().variant;
const enabled = variant === "development" || variant === "preview";

export const TIMELINE_ROUTES = {
  TimelineStress: {
    title: "Timeline stress",
    screen: TimelineStressScreen,
    enabled,
    // The Thread route's header, so the feed is measured and laid out under
    // the same glass it scrolls behind in a thread.
    options: GLASS_HEADER,
    linkParams: ["seconds", "controls", "scene", "live"],
  },
} satisfies Record<string, ExtraRoute>;
