import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Host } from "./devices";
import type { Env, RunOptions, RunResult } from "./process";

/** Test double for device scripts: scripted command results, captured output. */

export interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly options: RunOptions;
  /** `<program basename> <args...>` for matching and assertions. */
  readonly line: string;
}

export type Responder = RunResult | ((call: Call) => RunResult);

export interface FakeHost {
  readonly host: Host;
  readonly calls: Call[];
  readonly out: string[];
  readonly err: string[];
  /** Adds a responder for commands whose line starts with `prefix`; later rules win. */
  readonly on: (prefix: string, respond: Responder) => void;
}

export const ok = (stdout = ""): RunResult => ({ status: 0, stdout, stderr: "" });
export const fail = (stderr: string, status = 1): RunResult => ({ status, stdout: "", stderr });

export function fakeHost(options: { env?: Env; now?: Date } = {}): FakeHost {
  const rules: { prefix: string; respond: Responder }[] = [];
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const home = mkdtempSync(path.join(os.tmpdir(), "noli-fake-home-"));
  const host: Host = {
    env: options.env ?? {},
    home,
    now: () => options.now ?? new Date("2026-10-15T12:00:00Z"),
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    run: (program, args, runOptions = {}) => {
      const line = [path.basename(program), ...args].join(" ");
      const call: Call = { program, args, options: runOptions, line };
      calls.push(call);
      const rule = [...rules].reverse().find((entry) => line.startsWith(entry.prefix));
      if (!rule) throw new Error(`unexpected command: ${line}`);
      return typeof rule.respond === "function" ? rule.respond(call) : rule.respond;
    },
  };
  return {
    host,
    calls,
    out,
    err,
    on: (prefix, respond) => rules.push({ prefix, respond }),
  };
}

/** A fake $ANDROID_HOME whose build-tools contain (empty) aapt2 files. */
export function fakeAndroidHome(versions: readonly string[]): string {
  const home = mkdtempSync(path.join(os.tmpdir(), "noli-fake-sdk-"));
  for (const version of versions) {
    mkdirSync(path.join(home, "build-tools", version), { recursive: true });
    writeFileSync(path.join(home, "build-tools", version, "aapt2"), "");
  }
  return home;
}
