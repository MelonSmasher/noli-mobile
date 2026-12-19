import { useAtomValue } from "@effect/atom-react";
import type { LinkedThreadTarget } from "@noli/client-runtime/linked-thread";
import type { EnvironmentId, OrchestrationV2Subagent } from "@noli/contracts";
import { useState } from "react";

import { useEnvironments } from "./environments";
import { peerLinkEnvironment, useLinkedEnvironments } from "./peerLinks";
import { useEnvironmentQuery } from "./query";

/**
 * What places a delegated task's thread: this app's own connections, and the links `environmentId`
 * holds. Links are listed only while a task runs somewhere this app is not connected to.
 */
export function useLinkedThreadReach(
  environmentId: EnvironmentId,
  subagents: ReadonlyArray<Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">>,
) {
  const { presentationById } = useEnvironments();
  const ownConnection = (id: EnvironmentId) => {
    const own = presentationById.get(id);
    return own && { connected: own.connection.phase === "connected" };
  };
  const remote = subagents.flatMap((subagent) =>
    subagent.childThreadId === null &&
    subagent.remoteChild !== undefined &&
    ownConnection(subagent.remoteChild.environmentId)?.connected !== true
      ? [subagent.remoteChild.environmentId]
      : [],
  );
  const links = useLinkedEnvironments(remote.length > 0 ? environmentId : null, remote);
  return { ownConnection, isLinked: (id: EnvironmentId) => links.has(id) };
}

export type LinkedEnvironmentConnectState =
  | { readonly phase: "idle" | "connecting" }
  | { readonly phase: "unreachable"; readonly label: string };

/** How connecting to a linked environment ended; the caller pairs by hand on `manual`. */
export type LinkedEnvironmentConnection =
  | { readonly type: "connected" }
  | { readonly type: "unreachable"; readonly label: string }
  | { readonly type: "manual"; readonly label: string; readonly host: string | null };

/**
 * Connects this app to the environment `target` lives in. The app reaches a machine only once it
 * is paired over Noli Mesh, so the caller always opens the pairing flow (decision O2); upstream's
 * one-step pairing through the linking environment is not carried.
 */
export function useConnectLinkedEnvironment(target: LinkedThreadTarget) {
  const [state] = useState<LinkedEnvironmentConnectState>({ phase: "idle" });
  const connect = async (): Promise<LinkedEnvironmentConnection> => ({
    type: "manual",
    label: target.label,
    host: null,
  });
  return { state, connect };
}

/**
 * The thread of `target`, streamed through the environment that links to it. The stream runs only
 * while `active`; what it last showed stays, so coming back to the screen shows it at once.
 */
export function useLinkedThreadView(target: LinkedThreadTarget, active: boolean) {
  const viewTarget = {
    environmentId: target.viaEnvironmentId,
    input: { environmentId: target.environmentId, threadId: target.threadId },
  };
  const live = useEnvironmentQuery(active ? peerLinkEnvironment.threadView(viewTarget) : null);
  const view = useAtomValue(peerLinkEnvironment.lastThreadView(viewTarget));
  return {
    view,
    /** Why the stream is not running: it ended, or it waits to ask again. */
    error: live.failure ?? view?.error ?? null,
    /** Asks again now. */
    retry: live.refresh,
  };
}
