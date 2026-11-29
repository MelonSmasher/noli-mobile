import { readBuildInfo } from "../../../build-info";
import type { ExtraRoute } from "../../../navigation/extensions";
import { InboxStressScreen } from "./InboxStressScreen";

/**
 * The inbox stress list exists in development builds and in preview builds
 * (release JavaScript, which perf numbers and the nav-map UI tests' row tap
 * need); production builds register no route, so its generated inbox cannot
 * be reached there.
 */
const variant = readBuildInfo().variant;
const enabled = variant === "development" || variant === "preview";

export const INBOX_ROUTES = {
  InboxStress: {
    title: "Inbox stress list",
    screen: InboxStressScreen,
    enabled,
    linkParams: ["icons", "connections"],
  },
} satisfies Record<string, ExtraRoute>;
