import { useEffect, useSyncExternalStore } from "react";

import { useAppData, useServer } from "../../data";
import type { ActionState } from "./actions";
import { workspaceFeed, type DiffEntry, type WorkspaceFeed, type WorkspaceView } from "./feed";
import { badgeLabel } from "./model";

/**
 * The thread's workspace feed, subscribed while `enabled` (the screen is
 * focused). Following the machine's connection is the hook's job, so every
 * viewer keeps the feed's idea of online current.
 */
export function useWorkspaceFeed(
  machineId: string,
  threadId: string,
  { enabled = true }: { readonly enabled?: boolean } = {},
): WorkspaceFeed {
  const data = useAppData();
  const server = useServer(machineId);
  // Looked up each render: an idle feed leaves the registry, and the next focus finds its successor.
  const feed = workspaceFeed(data, machineId, threadId);
  const online = server?.online ?? false;
  const serverId = server?.serverId ?? null;
  useEffect(() => feed.connection(online, serverId), [feed, online, serverId]);
  useEffect(() => (enabled ? feed.acquire() : undefined), [feed, enabled]);
  return feed;
}

export function useWorkspaceView(feed: WorkspaceFeed): WorkspaceView {
  return useSyncExternalStore(feed.view.subscribe, feed.view.get);
}

export function useDiffEntries(feed: WorkspaceFeed): ReadonlyMap<string, DiffEntry> {
  return useSyncExternalStore(feed.diffs.subscribe, feed.diffs.get);
}

export function useGitAction(feed: WorkspaceFeed): ActionState | null {
  return useSyncExternalStore(feed.action.subscribe, feed.action.get);
}

/** The thread header's Changes badge: file count, `0` when clean, `—` before the first state. */
export function useChangesBadge(
  machineId: string,
  threadId: string,
  { enabled = true }: { readonly enabled?: boolean } = {},
): number | string | undefined {
  const feed = useWorkspaceFeed(machineId, threadId, { enabled });
  const workspace = useWorkspaceView(feed).workspace;
  // A machine that isn't paired never sends a state: no badge rather than a lasting "—".
  return useServer(machineId) ? badgeLabel(workspace) : undefined;
}
