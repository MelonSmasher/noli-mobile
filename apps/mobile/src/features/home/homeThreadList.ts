import * as HomeProjectScopes from "@noli/client-runtime/state/home-project-scopes";
import type { EnvironmentProject } from "@noli/client-runtime/state/shell";
import type { EnvironmentId, SidebarProjectGroupingMode } from "@noli/contracts";

import { m, type MessageResolver } from "../../i18n/messages";

export {
  findHomeProjectScope,
  homeProjectIconFallbacksByKey,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
  type HomeProjectScope,
  type HomeProjectSortOrder,
} from "@noli/client-runtime/state/home-project-scopes";

export function buildHomeProjectScopes(
  input: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly environmentId: EnvironmentId | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<HomeProjectScopes.HomeProjectScope> {
  return HomeProjectScopes.buildHomeProjectScopes(input, resolve);
}
