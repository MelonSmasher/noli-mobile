import { redactLogValue } from "./redact";

const LEVELS = ["log", "info", "warn", "error", "debug"] as const;

type Level = (typeof LEVELS)[number];
type Writer = Pick<Console, Level>;

/**
 * Routes every console level through `redactLogValue`.
 * React Native forwards console output to the device log (os_log, logcat)
 * in release builds too, so this runs before anything else logs (index.ts).
 * There is no crash reporter or analytics to scrub. Returns a function
 * that restores the originals.
 */
export function installLogHygiene(target: Writer = console): () => void {
  const originals = new Map<Level, Writer[Level]>();
  for (const level of LEVELS) {
    const original = target[level];
    originals.set(level, original);
    target[level] = (...args: unknown[]) => original.apply(target, args.map(redactLogValue));
  }
  return () => {
    for (const [level, original] of originals) target[level] = original;
  };
}
