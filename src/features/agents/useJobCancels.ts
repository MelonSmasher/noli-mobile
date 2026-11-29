import type { BackgroundJob, UiCommand, WorkState } from "@melonsmasher/noli-contracts";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import { useAppData, useServer, useThread, type AppData } from "../../data";
import {
  afterOutcome,
  jobLabel,
  jobRows,
  reconcile,
  type CancelOutcome,
  type JobCancel,
  type JobRow,
  type WorkObservation,
} from "./jobs";

/**
 * The cancels this phone made in one session of a thread (one binding):
 * jobs and their cancels belong to that session, and another session's Work
 * reports never settle them. Shared by every surface that
 * lists the thread's jobs (Session sheet, the composer's settling banner), so
 * a cancel started in one shows in the other. Held for the app's lifetime,
 * never persisted: after a relaunch the live work list is the only truth.
 */
export class JobCancelStore {
  private cancels: ReadonlyMap<string, JobCancel> = new Map();
  /** The last Work this session reported; another session's reports are never recorded here. */
  private seen: Omit<WorkObservation, "nowMs"> = { live: false, jobIds: null, report: null };
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly threadId: string,
    readonly bindingId: string | null,
  ) {}

  readonly get = (): ReadonlyMap<string, JobCancel> => this.cancels;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  update(jobId: string, next: JobCancel | null): void {
    if (this.cancels.get(jobId) === (next ?? undefined)) return;
    const copy = new Map(this.cancels);
    if (next) copy.set(jobId, next);
    else copy.delete(jobId);
    this.cancels = copy;
    for (const listener of [...this.listeners]) listener();
  }

  /** Records this session's latest Work and reconciles every cancel against it. */
  record(work: Omit<WorkObservation, "nowMs">): void {
    this.seen = work;
    this.observe();
  }

  /** This session's last recorded Work, as of `nowMs`. */
  observation(nowMs = Date.now()): WorkObservation {
    return { ...this.seen, nowMs };
  }

  observe(work: WorkObservation = this.observation()): void {
    for (const [id, cancel] of this.cancels) this.update(id, reconcile(cancel, id, work));
  }
}

const stores = new WeakMap<AppData, Map<string, JobCancelStore>>();

/** The one store for a session (binding) of a thread of this app's data. */
export function jobCancelStore(
  data: AppData,
  machineId: string,
  threadId: string,
  bindingId: string | null,
): JobCancelStore {
  let bySession = stores.get(data);
  if (!bySession) stores.set(data, (bySession = new Map()));
  const key = JSON.stringify([machineId, threadId, bindingId]);
  let store = bySession.get(key);
  if (!store) bySession.set(key, (store = new JobCancelStore(threadId, bindingId)));
  return store;
}

export interface JobWork {
  /** The thread's binding the report was observed under; only its own session's reports count. */
  readonly bindingId: string | null;
  /** A current live stream on a connected machine. */
  readonly live: boolean;
  /**
   * The latest `Work` report, retained across a disconnect (its jobs count
   * only while `live`); null when the bridge reported none.
   */
  readonly report: WorkState | null;
}

export interface JobCancels {
  readonly rows: readonly JobRow[];
  /** Asks the bridge to cancel `job`; never queued: offline it fails at once. */
  cancel(job: BackgroundJob): Promise<void>;
}

/** Job rows and Cancel for one thread, reconciled against its live work list. */
export function useJobCancels(
  store: JobCancelStore,
  work: JobWork,
  mutate: (command: UiCommand) => Promise<CancelOutcome>,
): JobCancels {
  const cancels = useSyncExternalStore(store.subscribe, store.get);
  // Another session's Work report says nothing about this session's jobs.
  const own = work.bindingId === store.bindingId;
  const live = own && work.live;
  const report = own ? work.report : null;
  const jobs = live ? (report?.jobs ?? null) : null;
  const ids = useMemo(() => (jobs ? new Set(jobs.map((job) => job.id)) : null), [jobs]);
  // Each store keeps its own session's last Work, so a cancel that settles
  // after the thread moved to another session reconciles against its own.
  useEffect(() => {
    if (own) store.record({ live, jobIds: ids, report });
  }, [store, own, live, ids, report]);

  // A confirmed cancel times out to "not confirmed" even if nothing else changes.
  const waiting = [...cancels.values()].some((cancel) => cancel.phase === "confirming");
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => store.observe(), 1000);
    return () => clearInterval(timer);
  }, [waiting, store]);

  const cancel = useCallback(
    async (job: BackgroundJob) => {
      const current = store.get().get(job.id);
      if (current && current.phase !== "refused") return;
      store.update(job.id, { phase: "cancelling", label: jobLabel(job), startedMs: Date.now() });
      let outcome: CancelOutcome;
      try {
        outcome = await mutate({
          command: "jobs.cancel",
          thread_id: store.threadId,
          job_id: job.id,
        });
      } catch (error) {
        outcome = {
          state: "failed",
          error: { message: error instanceof Error ? error.message : String(error) },
        };
      }
      // `store` is the session the cancel was made in, whatever the thread shows now.
      const sent = store.get().get(job.id);
      if (sent) store.update(job.id, afterOutcome(sent, outcome, store.observation()));
      store.observe();
    },
    [mutate, store],
  );

  const rows = useMemo(() => jobRows(jobs ?? [], cancels), [jobs, cancels]);
  return { rows, cancel };
}

/** Why Cancel can't be used now, or null: offline, no live session, or the bridge can't. */
export function cancelReason(
  online: boolean,
  live: boolean,
  capability: { readonly available: boolean; readonly detail?: string | null } | undefined,
): string | null {
  if (!online) return "The machine is offline.";
  if (!live) return "Waiting for the session's live state.";
  if (capability?.available) return null;
  return capability?.detail ? capability.detail : "This machine can't cancel background jobs.";
}

export interface ThreadJobs extends JobCancels {
  readonly reason: string | null;
  /** The work list is current: a live session stream on a connected machine. */
  readonly live: boolean;
}

/**
 * A thread's background jobs from its live `Work` snapshot, with Cancel.
 * Retained values after a disconnect are never treated as current.
 */
export function useThreadJobs(
  machineId: string,
  threadId: string,
  options: { readonly enabled?: boolean } = {},
): ThreadJobs {
  const data = useAppData();
  const online = useServer(machineId)?.online ?? false;
  const window = useThread(machineId, threadId, { enabled: options.enabled ?? true });
  const live = online && window.liveness === "live" && window.live !== null;
  const bindingId = window.thread?.binding_id ?? null;
  const report = window.live?.work ?? null;
  const work = useMemo(() => ({ bindingId, live, report }), [bindingId, live, report]);
  const mutate = useCallback(
    (command: UiCommand) => data.mutate(machineId, command),
    [data, machineId],
  );
  const cancels = useJobCancels(jobCancelStore(data, machineId, threadId, bindingId), work, mutate);
  const reason = cancelReason(
    online,
    live,
    window.live?.agent_controls?.capabilities["work.cancel"],
  );
  return { ...cancels, reason, live };
}
