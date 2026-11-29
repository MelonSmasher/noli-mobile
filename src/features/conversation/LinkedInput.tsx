import type { TimelineItem } from "@melonsmasher/noli-contracts";

import { useServer, useThread } from "../../data";
import { Notice } from "../../ui/Notice";

/*
 * A thread link may name one request in it
 * (`thread/:machine/:thread?input=<request id>`): an agent asking for an approval or an answer. The link
 * only locates and describes it. Answering stays in the thread's own card,
 * which is live only while the request is, so a stale link can never reach
 * a control.
 */

export type LinkedInputState =
  | { readonly kind: "loading" }
  | { readonly kind: "missing" }
  | { readonly kind: "closed"; readonly state: "answered" | "cancelled" | "expired" }
  | { readonly kind: "waiting" };

/** What the thread's items say about request `requestId`. */
export function linkedInputState(
  items: readonly TimelineItem[],
  requestId: string,
  settled: boolean,
): LinkedInputState {
  for (let index = items.length - 1; index >= 0; index--) {
    const body = items[index]!.body;
    if (body.kind !== "input" || body.request_id !== requestId) continue;
    return body.state === "live" ? { kind: "waiting" } : { kind: "closed", state: body.state };
  }
  return settled ? { kind: "missing" } : { kind: "loading" };
}

const CLOSED = {
  answered: "That request was already answered.",
  cancelled: "That request was cancelled.",
  expired: "That request expired.",
} as const;

export function LinkedInputNotice({
  machineId,
  threadId,
  requestId,
  enabled,
}: {
  readonly machineId: string;
  readonly threadId: string;
  readonly requestId: string;
  readonly enabled: boolean;
}) {
  const online = useServer(machineId)?.online ?? false;
  const window = useThread(machineId, threadId, { enabled });
  // Live and synced, or offline with the saved history: either way the items are all there is.
  const settled = window.synced || (window.source === "cache" && !online);
  const state = linkedInputState(window.items, requestId, settled);
  switch (state.kind) {
    case "loading":
      return null;
    case "missing":
      return (
        <Notice
          tone="warn"
          title="That request isn't in this thread"
          detail="The link points at a request this thread doesn't show anymore. Nothing was answered."
          testID="thread.linkInput.missing"
        />
      );
    case "closed":
      return (
        <Notice
          tone="info"
          title={CLOSED[state.state]}
          detail="The link is out of date; nothing was answered from it."
          testID="thread.linkInput.closed"
        />
      );
    case "waiting":
      return (
        <Notice
          tone="info"
          title="An agent is waiting for your answer"
          detail="Answer it in the thread. Opening the link didn't answer it."
          testID="thread.linkInput.waiting"
        />
      );
  }
}
