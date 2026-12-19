/**
 * An issue's state as the desktop shows it: open, done, or stopped some other way than done, so
 * work that stopped never looks like work that finished.
 */
export type IssueStateTone = "open" | "completed" | "stopped";

export function issueStateTone(state: {
  readonly category?: string;
  readonly closeReason?: string;
}): IssueStateTone {
  if (state.category === "open") return "open";
  return state.closeReason === undefined || state.closeReason === "completed"
    ? "completed"
    : "stopped";
}
