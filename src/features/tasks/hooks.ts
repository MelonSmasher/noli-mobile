import type {
  ForgeApprovalSubject,
  ForgeCacheContext,
  ForgeReadOwner,
  ForgeRepositoryRef,
  Project,
  RepositoryIdentity,
} from "@melonsmasher/noli-contracts";
import { useIsFocused } from "@react-navigation/native";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import {
  AppDataContext,
  useInbox,
  useServer,
  useServerInfo,
  type ServerEntry,
  type UiErrorLike,
} from "../../data";
import { failureOf, TasksClient } from "./client";
import {
  ACTOR_MISSING,
  accountProblem,
  projectRepository,
  repositoryOwner,
  tasksAvailable,
  tasksUnavailableReason,
} from "./model/project";

/**
 * The Tasks client over the app's data layer. Without a data provider (an
 * unpaired screen rendered alone) it exists but refuses every request, so
 * routes still show their real empty state.
 */
export function useTasksClient(): TasksClient {
  const data = useContext(AppDataContext);
  return useMemo(() => new TasksClient(data), [data]);
}

/** Whether a paired server offers Tasks (its granted features), never by trial call. */
export function useTasksAvailable(machineId: string): boolean {
  const server = useServer(machineId);
  return server !== null && tasksAvailable(server.features);
}

export interface ReadState<T> {
  readonly value: T | null;
  /** When `value` was read: now for a live read, the save time for a cached one. */
  readonly savedMs: number | null;
  /** `value` came from this screen's own read of the server, not from the phone's cache. */
  readonly live: boolean;
  readonly loading: boolean;
  readonly error: UiErrorLike | null;
  /** Read again (pull to refresh, after a write). */
  refresh(): void;
}

/**
 * A forge read shown cached-first: the phone's last saved copy (labelled
 * with its age), then the server's answer while the screen is focused and
 * the machine online. No polling: it reads again on focus, on `refresh` and
 * when `key` changes. `key` null reads nothing.
 */
export function useCachedRead<T>(
  machineId: string,
  key: string | null,
  load: () => Promise<T>,
  options: { readonly persist?: boolean; readonly online: boolean },
): ReadState<T> {
  const data = useContext(AppDataContext);
  const focused = useIsFocused();
  const persist = options.persist ?? true;
  const online = options.online;
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  /** State belongs to the key it was read for; another key starts empty. */
  const [state, setState] = useState<
    Omit<ReadState<T>, "refresh"> & { readonly key: string | null }
  >({
    key: null,
    value: null,
    savedMs: null,
    live: false,
    loading: false,
    error: null,
  });
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!data) return;
    if (!key) return;
    let current = true;
    const own = (prior: typeof state) =>
      prior.key === key
        ? prior
        : { key, value: null, savedMs: null, live: false, loading: false, error: null };
    const run = async () => {
      if (persist) {
        const saved = await data.snapshots.get<T>(machineId, key);
        if (current && saved) {
          setState((prior) => {
            const base = own(prior);
            return base.live || base.value !== null
              ? base
              : { ...base, value: saved.value, savedMs: saved.savedMs };
          });
        }
      }
      if (!current || !focused || !online) return;
      setState((prior) => ({ ...own(prior), loading: true, error: null }));
      try {
        const value = await latest.current();
        if (!current) return;
        setState({ key, value, savedMs: Date.now(), live: true, loading: false, error: null });
        if (persist) await data.snapshots.put(machineId, key, value).catch(() => undefined);
      } catch (error) {
        if (current)
          setState((prior) => ({ ...own(prior), loading: false, error: failureOf(error) }));
      }
    };
    void run();
    return () => {
      current = false;
    };
  }, [data, machineId, key, focused, online, persist, revision]);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  if (state.key !== key) {
    return { value: null, savedMs: null, live: false, loading: false, error: null, refresh };
  }
  return {
    value: state.value,
    savedMs: state.savedMs,
    live: state.live,
    loading: state.loading,
    error: state.error,
    refresh,
  };
}

/** The time, refreshed every 30 seconds while mounted (expiry and staleness labels). */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** A project's Tasks context: where it is and, once ready, the owner every read uses. */
export type ProjectSession =
  | { readonly state: "unpaired" }
  | { readonly state: "unsupported"; readonly reason: string; readonly server: ServerEntry }
  | { readonly state: "missing"; readonly server: ServerEntry; readonly loading: boolean }
  | {
      readonly state: "no-repository";
      readonly reason: string;
      readonly server: ServerEntry;
      readonly project: Project;
    }
  | {
      /** Asking the machine which account acts for the repository. */
      readonly state: "checking";
      readonly server: ServerEntry;
      readonly project: Project;
    }
  | {
      /**
       * Why the account can't be used: the server says none is bound, signed
       * in or valid (`account`); it answered for another repository
       * (`mismatch`); or it couldn't be asked or the account changed since
       * (`unchecked`).
       */
      readonly state: "account" | "mismatch" | "unchecked";
      readonly reason: string;
      readonly server: ServerEntry;
      readonly project: Project;
      /** Asks the machine again; absent while it's offline. */
      readonly retry?: () => void;
    }
  | ReadySession;

export interface ReadySession {
  readonly state: "ready";
  readonly server: ServerEntry;
  readonly project: Project;
  readonly identity: RepositoryIdentity;
  readonly repository: ForgeRepositoryRef;
  readonly context: ForgeCacheContext;
  readonly owner: ForgeReadOwner;
  readonly subject: ForgeApprovalSubject;
  /** Writes need the machine online; cached reads don't. */
  readonly online: boolean;
}

/**
 * Resolves `projectId` on `machineId` to its forge repository and acting
 * account (`forge.cache_context`). The last confirmed account is kept with
 * the cache, so an offline machine still shows its saved reads; nothing is
 * written then.
 */
export function useProjectSession(machineId: string, projectId: string): ProjectSession {
  const server = useServer(machineId);
  const focused = useIsFocused();
  const available = server !== null && tasksAvailable(server.features);
  const inbox = useInbox(machineId, { enabled: focused && available });
  const info = useServerInfo(machineId, { enabled: focused && available });
  const client = useTasksClient();
  const project = inbox.projects.find((entry) => entry.id === projectId) ?? null;
  const repository = project ? projectRepository(project) : null;
  const ref = repository?.state === "ready" ? repository.repository : null;
  const refKey = ref ? JSON.stringify(ref) : null;
  const online = server?.online ?? false;
  const context = useCachedRead<ForgeCacheContext>(
    machineId,
    refKey && available ? `tasks/context/${refKey}` : null,
    async () => {
      const result = await client.read(machineId, {
        command: "forge",
        request: { op: "cache_context", repository: ref! },
      });
      if (result.op !== "cache_context")
        throw new Error("The machine didn't report its forge account.");
      return result.result;
    },
    { online },
  );
  if (!server) return { state: "unpaired" };
  if (!available) {
    return {
      state: "unsupported",
      reason: server.online
        ? tasksUnavailableReason(server.features)
        : `Connect ${server.label} to check whether it offers Tasks.`,
      server,
    };
  }
  if (!project) return { state: "missing", server, loading: inbox.source === "none" };
  if (repository?.state !== "ready") {
    return { state: "no-repository", reason: repository!.reason, server, project };
  }
  const retry = online ? { retry: context.refresh } : {};
  if (context.error && !context.value) {
    return context.error.code === ACTOR_MISSING
      ? {
          state: "account",
          reason: "Choose this repository's forge account in Noli on desktop.",
          server,
          project,
          ...retry,
        }
      : { state: "unchecked", reason: context.error.message, server, project, ...retry };
  }
  if (!context.value) {
    return online
      ? { state: "checking", server, project }
      : {
          state: "unchecked",
          reason: `${server.label} is offline and nothing is saved on this phone yet.`,
          server,
          project,
        };
  }
  const problem = info.info
    ? accountProblem(context.value, repository.repository, info.info.forges)
    : null;
  if (problem && context.live) {
    return {
      state: problem.kind === "changed" ? "unchecked" : problem.kind,
      reason: problem.reason,
      server,
      project,
      ...retry,
    };
  }
  return {
    state: "ready",
    server,
    project,
    identity: repository.identity,
    repository: repository.repository,
    context: context.value,
    owner: repositoryOwner(context.value),
    subject: { kind: "repository_human", repository: repository.repository },
    online,
  };
}
