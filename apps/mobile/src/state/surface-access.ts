import {
  AuthFilesystemReadScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type EnvironmentId,
} from "@noli/contracts";

import { useEnvironmentScopeDenied } from "./session";

/**
 * Which of a thread's own surfaces its environment's session refuses, for hiding their entry
 * points (a chat-only phone's session drops them: section 7 of .noli-port/PORT-PLAN.md). Each is
 * true only once the host has answered without the scope, so nothing hides while it loads.
 */
export function useSurfaceDenials(environmentId: EnvironmentId | null): {
  readonly files: boolean;
  readonly terminal: boolean;
} {
  const files = useEnvironmentScopeDenied(environmentId, AuthFilesystemReadScope);
  const terminalRead = useEnvironmentScopeDenied(environmentId, AuthTerminalReadScope);
  const terminalOperate = useEnvironmentScopeDenied(environmentId, AuthTerminalOperateScope);
  return { files, terminal: terminalRead && terminalOperate };
}
