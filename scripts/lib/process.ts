import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";

/** Environment maps; NodeJS.ProcessEnv requires NODE_ENV under Expo's typings. */
export type Env = Readonly<Record<string, string | undefined>>;

export interface RunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export class CommandError extends Error {
  constructor(
    readonly command: string,
    readonly result: RunResult,
  ) {
    super(
      `${command} exited with ${result.status}: ${result.stderr.trim() || result.stdout.trim()}`,
    );
    this.name = "CommandError";
  }
}

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Env;
  /** Stream output to this process instead of capturing it. */
  readonly inherit?: boolean;
  readonly input?: string;
}

/** Runs a program without a shell. A spawn failure reports status 127. */
export function run(program: string, args: readonly string[], options: RunOptions = {}): RunResult {
  const spawnOptions: SpawnSyncOptions = {
    cwd: options.cwd,
    // Env is ProcessEnv without Expo's required NODE_ENV; child processes accept any map.
    env: (options.env ?? process.env) as NodeJS.ProcessEnv,
    encoding: "utf8",
    input: options.input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: options.inherit ? ["ignore", "inherit", "inherit"] : "pipe",
  };
  const result = spawnSync(program, [...args], spawnOptions);
  if (result.error) {
    return { status: 127, stdout: "", stderr: String(result.error.message) };
  }
  return {
    status: result.status ?? 1,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
  };
}

/** Runs a program and throws CommandError unless it exits 0. */
export function runChecked(
  program: string,
  args: readonly string[],
  options: RunOptions = {},
): RunResult {
  const result = run(program, args, options);
  if (result.status !== 0) throw new CommandError([program, ...args].join(" "), result);
  return result;
}

/**
 * The project root with symlinks resolved. @expo/fingerprint compares paths
 * against `git rev-parse --show-toplevel`, which resolves macOS /tmp to
 * /private/tmp; through a symlinked root it hashes the gitignored native dirs.
 */
export const PROJECT_ROOT = realpathSync(path.resolve(__dirname, "..", ".."));

export function androidHome(env: Env = process.env): string {
  const home = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT;
  if (!home || !existsSync(home)) {
    throw new Error("Set ANDROID_HOME to the Android SDK (see README: Toolchain).");
  }
  return home;
}
