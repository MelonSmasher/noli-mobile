import type {
  LiveState,
  SubagentInfo,
  TimelineBody,
  TimelineItem,
} from "@melonsmasher/noli-contracts";
import { createContext, use } from "react";

import type { AttachmentActions } from "./attachments";

export type AttachmentBody = Extract<TimelineBody, { kind: "attachment" }>;

/**
 * What rows need from the conversation around them. It changes rarely (live
 * process state, roster), never per streamed token, so reading it does not
 * re-render rows while a reply streams.
 */
export interface ConversationEnvironment {
  readonly machineId: string;
  readonly threadId: string;
  /** The session's live state, or null offline / from cache. */
  readonly live: LiveState | null;
  /** Every known sub-agent, for group cards' descendants. */
  readonly agents: readonly SubagentInfo[];
  /**
   * Historical, archived or offline: no live controls anywhere in the feed
   * (cancel, branch, answer, download). Read-only history only.
   */
  readonly readOnly: boolean;
  /** Opens a sub-agent's thread. */
  readonly openAgent?: (agentId: string) => void;
  /** Agent-returned files over the paired transport. Absent while read-only or offline. */
  readonly attachments?: AttachmentActions;
  /** Cancels a prompt still pending delivery (the composer's send pipeline). */
  readonly cancelPending?: (item: TimelineItem) => void;
  /** Opens the branch decision for a user entry. Absent when branching is not allowed. */
  readonly openBranch?: (item: TimelineItem) => void;
}

const EnvironmentContext = createContext<ConversationEnvironment | null>(null);

export const ConversationEnvironmentProvider = EnvironmentContext;

export function useConversationEnvironment(): ConversationEnvironment {
  const environment = use(EnvironmentContext);
  if (!environment) throw new Error("useConversationEnvironment must be used inside its provider");
  return environment;
}

/** Whether the root session process can still make progress (presentation `rootLive`). */
export function rootLive(live: LiveState | null): boolean {
  return live?.process === "live";
}
