import { mkdtempSync, rmSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { StorageLimits } from "../limits";
import type { Migration } from "../migrations";
import type { Scheduler } from "../persistence";
import { Storage, type ServerIdentity } from "../storage";
import { NodeSqliteDriver } from "./node-driver";
import { NodeFileStore } from "./node-files";

/** A manual clock and timer queue for persistence tests. */
export class ManualScheduler implements Scheduler {
  private time = 0;
  private sequence = 0;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    const id = ++this.sequence;
    this.timers.set(id, { at: this.time + ms, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  /** Advances time, firing due timers in order and letting their promises settle. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      await settle();
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort(([a, x], [b, y]) => x.at - y.at || a - b)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = Math.max(this.time, due[1].at);
      due[1].callback();
    }
    this.time = end;
    await settle();
  }
}

/** Lets pending promise chains (including SQLite calls) run to completion. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 50; round++) await nextTurn();
}

/** A database file and attachment directory in a fresh temporary directory. */
export class TestStorage {
  readonly directory = mkdtempSync(path.join(tmpdir(), "noli-storage-"));
  readonly databasePath = path.join(this.directory, "noli-cache.db");
  readonly files = new NodeFileStore(path.join(this.directory, "attachments"));
  clock = 1_760_000_000_000;
  driver: NodeSqliteDriver | null = null;

  async open(
    options: { limits?: Partial<StorageLimits>; migrations?: readonly Migration[] } = {},
  ): Promise<Storage> {
    this.driver = new NodeSqliteDriver(this.databasePath);
    return Storage.open({
      driver: this.driver,
      files: this.files,
      now: () => this.clock,
      ...options,
    });
  }

  /** Closes and reopens, like a process restart. */
  async reopen(
    storage: Storage,
    options: { limits?: Partial<StorageLimits>; migrations?: readonly Migration[] } = {},
  ): Promise<Storage> {
    await storage.close();
    return this.open(options);
  }

  dispose(): void {
    try {
      this.driver?.db.close();
    } catch {
      // Already closed.
    }
    rmSync(this.directory, { recursive: true, force: true });
  }
}

export const PHONE = "phone-instance-1";

export function server(instanceId: string, serverId: string, label = "Studio Mac"): ServerIdentity {
  return { appIdentity: PHONE, instanceId, serverId, label };
}
