import type {
  ForgeApprovalInput,
  ForgeApprovalSubject,
  InputPrompt,
  TimelineItem,
} from "@melonsmasher/noli-contracts";
import {
  liveInputCount,
  liveInputFor,
  oldestLiveInput,
  type InputBody,
} from "@melonsmasher/noli-presentation/forge";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import type { ComposerPort } from "../port";

export type { InputBody };

const RECOMMENDED = " (Recommended)";

/** OMP marks its default by suffixing the label; show it as a badge instead. */
export function splitRecommended(label: string): { text: string; recommended: boolean } {
  return label.endsWith(RECOMMENDED)
    ? { text: label.slice(0, -RECOMMENDED.length), recommended: true }
    : { text: label, recommended: false };
}

/** Whether the composer's text is how this prompt is answered. */
export function takesComposerText(body: InputBody): boolean {
  const p = body.prompt;
  return p.kind === "text" || p.kind === "editor" || (p.kind === "select" && !!p.custom);
}

export const KIND_LABEL: Readonly<Record<InputPrompt["kind"], string>> = {
  approval: "Approve tool",
  forge_approval: "Approve forge operation",
  forge_read_consent: "Permit CI content read",
  select: "Pick one",
  ask: "Questions",
  confirm: "Confirm",
  text: "Answer",
  editor: "Write",
};

/** The dock of one conversation: its machine and thread. */
export function dockKey(machineId: string, threadId: string): string {
  return JSON.stringify([machineId, threadId]);
}

const NONE: readonly string[] = [];

/**
 * Request IDs answered from this device, per conversation (desktop
 * `#answeredInputs`). Each stays hidden from the dock while the server still
 * reports it live, so a confirmed decision does not reappear before the
 * stream catches up; one the server no longer reports live is forgotten.
 */
class AnsweredInputs {
  private readonly answered = new Map<string, readonly string[]>();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get(key: string): readonly string[] {
    return this.answered.get(key) ?? NONE;
  }

  add(key: string, requestId: string): void {
    const current = this.get(key);
    if (!current.includes(requestId)) this.set(key, [...current, requestId]);
  }

  /** Keeps only the IDs the server still reports live (desktop `reconcileAnswers`). */
  reconcile(key: string, ...sources: readonly (readonly Pick<TimelineItem, "body">[])[]): void {
    const answered = this.get(key);
    if (!answered.length) return;
    const live = new Set<string>();
    for (const items of sources)
      for (const item of items)
        if (item.body.kind === "input" && item.body.state === "live")
          live.add(item.body.request_id);
    const remaining = answered.filter((id) => live.has(id));
    if (remaining.length !== answered.length) this.set(key, remaining);
  }

  private set(key: string, ids: readonly string[]): void {
    if (ids.length) this.answered.set(key, ids);
    else this.answered.delete(key);
    for (const listener of this.listeners) listener();
  }
}

/** App-wide, like the desktop store: answers survive the dock remounting. */
export const answeredInputs = new AnsweredInputs();

type Sources = [
  items: readonly Pick<TimelineItem, "body" | "created_ms">[],
  approvals: readonly ForgeApprovalInput[] | undefined,
  subject: ForgeApprovalSubject,
];

type PortSources = Pick<ComposerPort, "childId" | "thread" | "threadId" | "items" | "serverInfo">;

/** The conversation's unanswered prompts, as the dock queues them; null where no dock exists. */
function liveInputSources(port: PortSources, answered: readonly string[]): Sources | null {
  // Child conversations and archived threads have no message dock.
  if (port.childId !== null || port.thread?.state === "archived") return null;
  const approvals = port.serverInfo?.forge_approval_inputs;
  if (!answered.length)
    return [port.items, approvals, { kind: "thread", thread_id: port.threadId }];
  return [
    port.items.filter(({ body }) => body.kind !== "input" || !answered.includes(body.request_id)),
    approvals?.filter(({ body }) => body.kind !== "input" || !answered.includes(body.request_id)),
    { kind: "thread", thread_id: port.threadId },
  ];
}

/** One queued prompt of the conversation by request ID, or null once it is no longer live here. */
export function currentLiveInput(
  port: PortSources & Pick<ComposerPort, "machineId">,
  requestId: string,
): InputBody | null {
  const sources = liveInputSources(
    port,
    answeredInputs.get(dockKey(port.machineId, port.threadId)),
  );
  return sources ? liveInputFor(...sources, requestId) : null;
}

export interface LiveInput {
  /** The oldest unanswered prompt; it docks onto the composer. */
  readonly input: InputBody | null;
  /** Prompts queued in the dock, including the one it shows. */
  readonly count: number;
}

/** The message dock's prompt and queue length for the port's conversation. */
export function useLiveInput(port: ComposerPort): LiveInput {
  const key = dockKey(port.machineId, port.threadId);
  const answered = useSyncExternalStore(answeredInputs.subscribe, () => answeredInputs.get(key));
  const { childId, thread, threadId, items, serverInfo } = port;
  const approvals = serverInfo?.forge_approval_inputs;

  useEffect(() => {
    answeredInputs.reconcile(key, items, approvals ?? []);
  }, [key, items, approvals]);

  return useMemo(() => {
    const sources = liveInputSources({ childId, thread, threadId, items, serverInfo }, answered);
    return sources
      ? { input: oldestLiveInput(...sources), count: liveInputCount(...sources) }
      : { input: null, count: 0 };
  }, [childId, thread, threadId, items, serverInfo, answered]);
}
