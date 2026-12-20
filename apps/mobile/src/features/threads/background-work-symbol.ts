import type { PendingBackgroundWorkItem } from "@noli/client-runtime/state/thread-execution";
import type { OrchestrationV2Notification } from "@noli/contracts";

import type { AppSymbolName } from "../../components/ui/AppSymbol";

/** One piece of background work's symbol: a sub-agent is Noli's ghost. */
export function backgroundWorkSymbol(kind: PendingBackgroundWorkItem["kind"]): AppSymbolName {
  return kind === "subagent" ? "ghost" : kind === "monitor" ? "clock" : "terminal";
}

/** The status line's symbol: the ghost while any sub-agent is among the work, as on web. */
export function backgroundWorkLineSymbol(
  items: ReadonlyArray<Pick<PendingBackgroundWorkItem, "kind">>,
): AppSymbolName {
  return items.some((item) => item.kind === "subagent") ? "ghost" : "terminal";
}

/**
 * A notice's own symbol, as web picks it: the alert when it failed, before its source, and the
 * ghost for a sub-agent's or delegated task's. Null leaves the feed's symbol.
 */
export function noticeSymbol(
  notice: Pick<OrchestrationV2Notification, "outcome" | "source">,
): "alert" | "ghost" | null {
  if (notice.outcome === "failed") return "alert";
  return notice.source.kind === "subagent" || notice.source.kind === "delegated_task"
    ? "ghost"
    : null;
}
