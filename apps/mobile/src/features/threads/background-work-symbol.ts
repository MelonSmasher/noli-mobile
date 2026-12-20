import type { PendingBackgroundWorkItem } from "@noli/client-runtime/state/thread-execution";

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
