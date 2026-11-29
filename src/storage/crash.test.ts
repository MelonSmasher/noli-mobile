import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { comparePositions, toPosition } from "./position";
import { applyShellItems, applyThreadItems, EMPTY_SHELL, type ShellView } from "./read-models";
import { Storage } from "./storage";
import {
  CRASH_SERVER,
  CRASH_THREAD,
  crashJournals,
  shellAt,
  threadAt,
} from "./testing/crash-scenario";
import { random } from "./testing/fixtures";
import { NodeSqliteDriver } from "./testing/node-driver";
import { NodeFileStore } from "./testing/node-files";

/*
 * Kill-point test: a real process (bun, running the storage code with the
 * same SQL against a database file) applies generated stream journals and
 * persists them on the sliding cadence, and is SIGKILLed before a
 * transaction, between its statements, right before COMMIT, right after
 * COMMIT, or at a random moment. After every kill the stored read models
 * must be exactly what the stream produced up to the stored position (the
 * position is never ahead of, or behind, its items), and every acknowledged
 * position must be durable. A last run resumes from the stored positions and
 * must end with exactly the whole stream: nothing lost, nothing duplicated.
 */

const CHILD = path.join(__dirname, "testing", "crash-child.ts");
const BUN = process.env.BUN_BINARY ?? "bun";

interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function runChild(directory: string, seed: number, flags: readonly string[], killAfterMs?: number) {
  const args = [
    CHILD,
    path.join(directory, "noli-cache.db"),
    path.join(directory, "attachments"),
    path.join(directory, "acks.log"),
    String(seed),
    ...flags,
  ];
  const child = spawn(BUN, args, { stdio: ["ignore", "pipe", "pipe"] });
  const { promise, resolve } = Promise.withResolvers<ChildResult>();
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  // A real delay on purpose: the timed kill lands at an arbitrary moment of a
  // real process (possibly inside SQLite's own COMMIT), which no step hook reaches.
  const timer =
    killAfterMs === undefined ? undefined : setTimeout(() => child.kill("SIGKILL"), killAfterMs);
  child.on("close", (code, signal) => {
    clearTimeout(timer);
    resolve({ code, signal, stdout, stderr });
  });
  return promise;
}

function shellJson(view: ShellView): string {
  const sorted = <T>(map: ReadonlyMap<string, T>) =>
    [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([sorted(view.projects), sorted(view.threads), view.position]);
}

function threadJson(view: {
  thread: unknown;
  items: readonly unknown[];
  before: string | null;
  incomplete: boolean;
  queued: unknown;
  position: string | null;
}): string {
  return JSON.stringify([
    view.thread,
    view.items,
    view.before,
    view.incomplete,
    view.queued,
    view.position,
  ]);
}

/** Checks the stored state against the journals; returns what is stored. */
async function verify(directory: string, seed: number) {
  const journals = crashJournals(seed);
  const driver = new NodeSqliteDriver(path.join(directory, "noli-cache.db"));
  const storage = await Storage.open({
    driver,
    files: new NodeFileStore(path.join(directory, "attachments")),
  });
  try {
    expect(await driver.get("PRAGMA integrity_check")).toEqual({ integrity_check: "ok" });
    const ns = await storage.currentNamespace(CRASH_SERVER.appIdentity, CRASH_SERVER.instanceId);
    const thread = ns && (await storage.cache.loadThread(ns, CRASH_THREAD));
    const shell = ns && (await storage.cache.loadShell(ns));
    if (thread) {
      const ids = thread.items.map((item) => item.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(threadJson(thread)).toBe(threadJson(threadAt(journals.thread, thread.position)));
    }
    if (shell) {
      expect(shellJson(shell.view)).toBe(shellJson(shellAt(journals.shell, shell.view.position!)));
    }
    // An acknowledged position is durable: what is stored is at least as far.
    const log = path.join(directory, "acks.log");
    const acks = existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .flatMap((line) => JSON.parse(line) as { stream: string; position: string }[])
      : [];
    for (const ack of acks) {
      const stored = ack.stream === "shell" ? shell?.view.position : thread?.position;
      expect(stored).toBeDefined();
      expect(comparePositions(toPosition(ack.position), stored!)).toBeLessThanOrEqual(0);
    }
    return { thread, shell, acks: acks.length };
  } finally {
    await storage.close();
  }
}

/**
 * Ten runs on one database, each killed at a step (or, the last one, at a
 * random moment), verifying the stored state after every run.
 */
async function crashRounds(directory: string, seed: number, flags: readonly string[] = []) {
  const next = random(seed);
  const kinds = ["begin", "statement", "commit", "committed"] as const;
  const killed: string[] = [];
  for (let round = 0; round < 10; round++) {
    const kind = kinds[round % kinds.length]!;
    // Small counts: each run gets a few commits in before it dies, so the
    // rounds walk through the whole journal one crash at a time.
    const count =
      kind === "statement" ? 20 + Math.floor(next() * 180) : 3 + Math.floor(next() * 10);
    const timed = round === 9;
    const result = await runChild(
      directory,
      seed,
      timed ? flags : [...flags, "--kill", `${kind}:${count}`],
      timed ? 20 + Math.floor(next() * 60) : undefined,
    );
    if (result.signal === "SIGKILL") killed.push(timed ? "timed" : `${kind}:${count}`);
    else expect(result).toMatchObject({ code: 0, stdout: "done\n" });
    await verify(directory, seed);
  }
  return killed;
}

describe("kill points", () => {
  const directories: string[] = [];
  const directory = () => {
    const created = mkdtempSync(path.join(tmpdir(), "noli-crash-"));
    directories.push(created);
    return created;
  };
  afterAll(() => {
    for (const created of directories) rmSync(created, { recursive: true, force: true });
  });

  it.each([11, 23, 37])(
    "loses and duplicates nothing when killed before, during and after commits (seed %i)",
    async (seed) => {
      const database = directory();
      const killed = await crashRounds(database, seed);
      // Most rounds really died mid-run; a finished round still had to verify.
      expect(killed.length).toBeGreaterThanOrEqual(6);
      expect(killed.some((kill) => kill.startsWith("commit:"))).toBe(true);
      expect(killed.some((kill) => kill.startsWith("committed:"))).toBe(true);

      const last = await runChild(database, seed, []);
      expect(last).toMatchObject({ code: 0, signal: null, stdout: "done\n" });
      const { thread, shell, acks } = await verify(database, seed);
      expect(acks).toBeGreaterThan(0);
      const journals = crashJournals(seed);
      const whole = applyThreadItems(null, journals.thread);
      if (whole === null || "deleted" in whole) throw new Error("unreachable");
      expect(threadJson(thread!)).toBe(threadJson(whole));
      expect(shellJson(shell!.view)).toBe(
        shellJson(applyShellItems(EMPTY_SHELL, journals.shell).view),
      );
    },
    60_000,
  );

  it("detects a store that commits read models and positions separately (negative control)", async () => {
    // Without transactions a kill between statements leaves a position
    // without its items (or rows without their position); the checks above
    // must notice within a few kills.
    const database = directory();
    const next = random(5);
    let detected = false;
    for (let round = 0; round < 30 && !detected; round++) {
      const kill = `statement:${30 + Math.floor(next() * 120)}`;
      await runChild(database, 5, ["--autocommit", "--kill", kill]);
      detected = await verify(database, 5).then(
        () => false,
        () => true,
      );
    }
    expect(detected).toBe(true);
  }, 60_000);
});
