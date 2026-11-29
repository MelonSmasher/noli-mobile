import type { Project, ProjectIconAsset } from "@melonsmasher/noli-contracts";

import type { StoredProjectIcon } from "../../../data";
import { ProjectIconCache, type IconClock, type IconSource } from "../icon-cache";

/** A clock tests advance by hand; due callbacks run on `advance`. */
export class ManualIconClock implements IconClock {
  time = 1_800_000_000_000;
  private queue: { at: number; run: () => void; id: number }[] = [];
  private next = 0;

  now = () => this.time;

  setTimeout = (callback: () => void, ms: number): unknown => {
    const id = ++this.next;
    this.queue.push({ at: this.time + ms, run: callback, id });
    return id;
  };

  clearTimeout = (handle: unknown): void => {
    this.queue = this.queue.filter((entry) => entry.id !== handle);
  };

  /** Runs everything due within `ms`, in time order. */
  advance(ms: number): void {
    const until = this.time + ms;
    for (;;) {
      this.queue.sort((a, b) => a.at - b.at || a.id - b.id);
      const due = this.queue[0];
      if (!due || due.at > until) break;
      this.queue.shift();
      this.time = Math.max(this.time, due.at);
      due.run();
    }
    this.time = until;
  }
}

export interface StoredIcon {
  readonly machineId: string;
  readonly project: Project;
  readonly asset: ProjectIconAsset | null;
}

/**
 * A cache over stored icons only, every machine offline: what a cold start
 * without a connection shows. For render tests.
 */
export function storedIconCache(icons: readonly StoredIcon[]): ProjectIconCache {
  const stored = new Map<string, Map<string, StoredProjectIcon>>();
  for (const icon of icons) {
    const machine = stored.get(icon.machineId) ?? new Map<string, StoredProjectIcon>();
    machine.set(icon.project.id, {
      path: icon.project.path,
      repositoryKey: icon.project.repository?.key ?? null,
      asset: icon.asset,
      checkedMs: 0,
    });
    stored.set(icon.machineId, machine);
  }
  const none = () => () => undefined;
  const source: IconSource = {
    online: () => false,
    namespace: () => "stored",
    subscribeServers: none,
    subscribeCleared: none,
    active: () => true,
    subscribeActive: none,
    load: (machineId, projectIds) => {
      const rows = stored.get(machineId);
      return Promise.resolve(
        new Map(projectIds.flatMap((id) => (rows?.has(id) ? [[id, rows.get(id)!] as const] : []))),
      );
    },
    shared: () => Promise.resolve(null),
    read: () => Promise.reject(new Error("offline")),
    save: () => Promise.resolve(),
    prune: () => Promise.resolve(),
  };
  return new ProjectIconCache(source, new ManualIconClock());
}
