import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { VARIANTS, type AppVariant, type IosTeamKind } from "../../app.config";
import {
  CommandError,
  PROJECT_ROOT,
  run,
  type Env,
  type RunOptions,
  type RunResult,
} from "./process";

export type Platform = "ios" | "android";

/** Command runner; the device scripts take it injected so tests never touch real devices. */
export type Runner = (program: string, args: readonly string[], options?: RunOptions) => RunResult;

export interface Host {
  readonly run: Runner;
  readonly env: Env;
  /** Home directory holding ~/.cache/noli-mobile and Xcode's provisioning profiles. */
  readonly home: string;
  readonly now: () => Date;
  /** Result lines (stdout). */
  readonly out: (line: string) => void;
  /** Diagnostics (stderr). */
  readonly err: (line: string) => void;
}

export function defaultHost(): Host {
  return {
    run,
    env: process.env,
    home: os.homedir(),
    now: () => new Date(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  };
}

/** Runs through the host and throws CommandError unless the program exits 0. */
export function runChecked(
  host: Host,
  program: string,
  args: readonly string[],
  options?: RunOptions,
): RunResult {
  const result = host.run(program, args, options);
  if (result.status !== 0) throw new CommandError([program, ...args].join(" "), result);
  return result;
}

export function withTempDir<T>(prefix: string, body: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function cacheDir(host: Host): string {
  return path.join(host.home, ".cache", "noli-mobile");
}

/** Xcode project, scheme and target name: the display name without spaces. */
export function xcodeProjectName(variant: AppVariant): string {
  return VARIANTS[variant].name.replace(/\s+/g, "");
}

export function variantForApplicationId(id: string): AppVariant | null {
  for (const variant of Object.keys(VARIANTS) as AppVariant[]) {
    if (VARIANTS[variant].applicationId === id) return variant;
  }
  return null;
}

export interface RunLogEntry {
  readonly script: string;
  readonly action: string;
  readonly device: string;
  readonly model: string | null;
  readonly osVersion: string | null;
  readonly variant: AppVariant | null;
  readonly result: "ok" | "failed";
  readonly error?: string;
}

/** Appends one JSON line per device run (device model and OS version). */
export function appendRunLog(host: Host, entry: RunLogEntry): void {
  const file = path.join(cacheDir(host), "device-runs.jsonl");
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ timestamp: host.now().toISOString(), ...entry })}\n`);
}

/**
 * Environment for `expo prebuild` and the native build that follows. The
 * fingerprint plugin hashes the evaluated app config, so whoever compares
 * fingerprints must compute them with this same environment.
 */
export function buildEnv(
  env: Env,
  variant: AppVariant,
  signing: {
    readonly teamId: string;
    readonly kind: IosTeamKind;
    readonly bundleId: string | undefined;
  } | null,
): Env {
  const next: Record<string, string | undefined> = {
    ...env,
    APP_VARIANT: variant,
    // Non-interactive prebuild: no "uncommitted changes" prompt.
    CI: "1",
    EXPO_NO_GIT_STATUS: "1",
  };
  delete next.NOLI_IOS_TEAM_ID;
  delete next.NOLI_IOS_TEAM_KIND;
  delete next.NOLI_IOS_BUNDLE_ID;
  if (signing) {
    next.NOLI_IOS_TEAM_ID = signing.teamId;
    next.NOLI_IOS_TEAM_KIND = signing.kind;
    if (signing.bundleId) next.NOLI_IOS_BUNDLE_ID = signing.bundleId;
  }
  return next;
}

/** `expo prebuild --clean` deletes ios/ and android/; refuse when git tracks anything there. */
export function assertNoTrackedNativeDirs(host: Host): void {
  const tracked = runChecked(host, "git", ["ls-files", "ios", "android"], {
    cwd: PROJECT_ROOT,
  }).stdout.trim();
  if (tracked) {
    throw new Error(
      `git tracks files under ios/ or android/; expo prebuild --clean would delete them:\n${tracked}`,
    );
  }
}

export function prebuild(host: Host, platform: Platform, env: Env): void {
  assertNoTrackedNativeDirs(host);
  runChecked(
    host,
    path.join(PROJECT_ROOT, "node_modules", ".bin", "expo"),
    ["prebuild", "--clean", "--platform", platform, "--no-install"],
    { cwd: PROJECT_ROOT, env, inherit: true },
  );
}

export function podInstall(host: Host, env: Env): void {
  runChecked(host, "pod", ["install"], {
    cwd: path.join(PROJECT_ROOT, "ios"),
    env,
    inherit: true,
  });
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
