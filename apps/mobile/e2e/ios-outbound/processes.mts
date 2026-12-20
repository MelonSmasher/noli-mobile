/**
 * The iOS gate's process watcher, its pure parts: reading `ps`, finding the simulator's processes
 * (every descendant of its launchd_sim), and keeping each one's sighting window, from its start
 * to the first look that finds it gone.
 */
import type { Process } from "./pktap.mts";

export interface PsRow {
  readonly pid: number;
  readonly ppid: number;
  /** When it started, from ps's elapsed time: not when a look first saw it. */
  readonly started: number;
  readonly path: string;
}

/** ps's elapsed time, [[dd-]hh:]mm:ss, in seconds. */
export function seconds(elapsed: string): number {
  const [days, clock] = elapsed.includes("-") ? elapsed.split("-") : ["0", elapsed];
  return (
    Number(days) * 86_400 + clock!.split(":").reduce((total, part) => total * 60 + Number(part), 0)
  );
}

/** `ps -axo pid=,ppid=,etime=,comm=` at `now` (seconds since the epoch). */
export function parsePs(stdout: string, now: number): ReadonlyArray<PsRow> {
  return stdout
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      started: now - seconds(match[3]!),
      path: match[4]!,
    }));
}

/**
 * The simulator's processes: every descendant of its launchd_sim, and the app by its home in the
 * simulator's own data wherever it hangs. Each comes with its topmost ancestor below launchd_sim
 * (null if it is one itself), so a process the app or the browser spawns takes their party.
 */
export function simulatorProcesses(
  rows: ReadonlyArray<PsRow>,
  launchd: number | null,
  appHome: string,
): ReadonlyArray<PsRow & { readonly ancestor: number | null }> {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const found: Array<PsRow & { readonly ancestor: number | null }> = [];
  for (const row of rows) {
    let top: PsRow | undefined = row;
    for (let depth = 0; top !== undefined && top.ppid !== launchd && depth < 64; depth += 1) {
      top = byPid.get(top.ppid);
    }
    if (launchd !== null && top !== undefined && top.ppid === launchd) {
      found.push({ ...row, ancestor: top.pid === row.pid ? null : top.pid });
    } else if (row.path.includes(appHome)) {
      found.push({ ...row, ancestor: null });
    }
  }
  return found;
}

// ps names an exiting process in parentheses: still the same one.
const exiting = (path: string) => /^\(.*\)$/.test(path);

/**
 * One look's bookkeeping: a known process still there is seen again; one gone is closed at this
 * look (the first that misses it); one new is returned, for its party to be found.
 */
export function observe<Row extends PsRow>(
  processes: Map<number, Process[]>,
  present: ReadonlyArray<Row>,
  now: number,
): ReadonlyArray<Row> {
  const fresh: Row[] = [];
  const here = new Set<number>();
  for (const row of present) {
    here.add(row.pid);
    const known = processes.get(row.pid)?.at(-1);
    const same =
      known !== undefined &&
      known.ended === undefined &&
      (known.path === row.path || exiting(row.path)) &&
      Math.abs(known.from - row.started) < 3;
    if (same) known.to = now;
    else fresh.push(row);
  }
  for (const entries of processes.values()) {
    const last = entries.at(-1)!;
    if (last.ended === undefined && !here.has(last.pid)) {
      last.to = now;
      last.ended = now;
    }
  }
  return fresh;
}

/**
 * The launchd domain `launchctl procinfo` names: another app's PID, "system" for a domain known
 * to be no app's (system, user/N, gui/N, login/N), or null for none or one this doesn't know.
 */
export function domainOf(procinfo: string): number | "system" | null {
  const domain = /^\s*domain = (\S+)/m.exec(procinfo)?.[1];
  if (domain === undefined) return null;
  const pid = /^pid\/(\d+)$/.exec(domain);
  if (pid !== null) return Number(pid[1]);
  // Only the domains known to be no app's; anything else, a format this doesn't know, is unread.
  return /^(system|(user|gui|login)\/\d+)$/.test(domain) ? "system" : null;
}

/**
 * How many packets tcpdump's log says it dropped: the kernel's count must be there, and any
 * dropped by anything else adds to it. Null when the kernel's count isn't.
 */
export function droppedIn(log: string): number | null {
  if (!/\d+ packets? dropped by kernel/.test(log)) return null;
  return [...log.matchAll(/(\d+) packets? dropped by \w+/g)].reduce(
    (sum, match) => sum + Number(match[1]),
    0,
  );
}
