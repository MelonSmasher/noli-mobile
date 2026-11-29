/**
 * One app process for the kill-point test (`crash.test.ts`), run with bun:
 * opens the store, hydrates the cached shell and thread, asks the "server"
 * (a generated journal) for everything after the stored positions, applies
 * it in small batches through the read models and persists on the sliding
 * cadence. It kills itself with SIGKILL at the step named by `--kill`
 * (`begin:N`, `statement:N`, `commit:N`, `committed:N`), or the test kills it
 * from outside. Every acknowledged position is appended to the ack log.
 *
 *   bun crash-child.ts <database> <files dir> <ack log> <seed> [--kill kind:N] [--autocommit]
 *
 * `--autocommit` runs without transactions: the test's negative control.
 */
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { CachePersistence } from "../persistence";
import { applyShellItems, applyThreadItems, EMPTY_SHELL, type ThreadState } from "../read-models";
import { Storage } from "../storage";
import { CRASH_SERVER, CRASH_THREAD, crashJournals } from "./crash-scenario";
import { random, replayAfter } from "./fixtures";
import { NodeSqliteDriver } from "./node-driver";
import { NodeFileStore } from "./node-files";

async function main(): Promise<void> {
  const [database, filesDir, ackLog, seedText, ...flags] = process.argv.slice(2);
  if (!database || !filesDir || !ackLog || !seedText) throw new Error("usage: see the header");
  const seed = Number(seedText);
  const killText = flags[flags.indexOf("--kill") + 1];
  const [killKind, killCount] = flags.includes("--kill") && killText ? killText.split(":") : [];
  const driver = new NodeSqliteDriver(database, {
    autocommit: flags.includes("--autocommit"),
    onStep: (kind, count) => {
      if (kind === killKind && count === Number(killCount)) process.kill(process.pid, "SIGKILL");
    },
  });
  const storage = await Storage.open({ driver, files: new NodeFileStore(filesDir) });
  const ns = await storage.bindServer(CRASH_SERVER);

  // Hydrate from the cache, then resume each stream after its stored position.
  let thread: ThreadState = await storage.cache.loadThread(ns, CRASH_THREAD);
  let shell = (await storage.cache.loadShell(ns))?.view ?? EMPTY_SHELL;
  const journals = crashJournals(seed);
  const threadItems = replayAfter(
    journals.thread,
    thread && !("deleted" in thread) ? thread.position : null,
  );
  const shellItems = replayAfter(journals.shell, shell.position);

  const persistence = new CachePersistence(storage.cache, {
    delayMs: 1,
    cooldownMs: 3,
    onCommitted: (receipt) => {
      if (receipt.committed.length > 0) {
        appendFileSync(ackLog, `${JSON.stringify(receipt.committed)}\n`);
      }
    },
    onError: (error) => {
      process.stderr.write(`persist failed: ${String(error)}\n`);
      process.exit(1);
    },
  });
  const next = random(seed * 7919 + Number(killCount ?? 0));
  let threadAt = 0;
  let shellAt = 0;
  while (threadAt < threadItems.length || shellAt < shellItems.length) {
    const size = 1 + Math.floor(next() * 6);
    if (shellAt >= shellItems.length || (threadAt < threadItems.length && next() < 0.6)) {
      thread = applyThreadItems(thread, threadItems.slice(threadAt, (threadAt += size)));
      persistence.thread(ns, CRASH_THREAD, thread);
    } else {
      const step = applyShellItems(shell, shellItems.slice(shellAt, (shellAt += size)));
      shell = step.view;
      persistence.shell(ns, shell, step.deletedThreads);
    }
    const roll = next();
    if (roll < 0.1) await persistence.flush();
    else await sleep(roll < 0.5 ? 0 : 2);
  }
  await persistence.flush();
  await storage.close();
  process.stdout.write("done\n");
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
