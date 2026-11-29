/** Desktop `format.ts` helpers the timeline uses. */

/** Local wall-clock time of an epoch-ms timestamp, e.g. "3:07 PM". */
export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** A short elapsed time: 850ms, 4.2s, 12s, 3m 5s, 2h 14m. */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  if (m < 60) return `${m}m ${rest}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** Bytes as "1 byte", "512 bytes", "4.5 KiB" or "12.3 MiB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  const unit = bytes < 1024 * 1024 ? "KiB" : "MiB";
  const size = bytes / (unit === "KiB" ? 1024 : 1024 * 1024);
  return `${size.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit}`;
}

const SUMMARY_KEYS = ["command", "path", "file_path", "pattern", "query", "url", "cmd", "glob"];

/** The argument most worth showing inline for a tool call, if any. */
export function toolArgSummary(name: string, args: unknown): string | null {
  if (typeof args !== "object" || args === null) return null;
  const a = args as Record<string, unknown>;
  for (const key of SUMMARY_KEYS) {
    const value = a[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  if (name === "edit" || name === "write") {
    const value = a.input ?? a.content;
    if (typeof value === "string") return value.split("\n")[0] ?? null;
  }
  return null;
}

const RECOMMENDED = " (Recommended)";

/** An option label without its " (Recommended)" suffix, and whether it had one. */
export function splitRecommended(label: string): { text: string; recommended: boolean } {
  return label.endsWith(RECOMMENDED)
    ? { text: label.slice(0, -RECOMMENDED.length), recommended: true }
    : { text: label, recommended: false };
}
