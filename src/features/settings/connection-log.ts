import type { ServerConnection, ServerEntry } from "../../data";
import { redactSecrets } from "../privacy/redact";

/**
 * This phone's record of how each paired machine's connection went: the
 * stages, reasons and retries the client reported, with
 * when it saw them. It is device-local and credential-free: reasons pass
 * through the privacy redaction and lose their network addresses before
 * they are kept, and nothing else of a session (method details, keys,
 * grants) is stored. The user can export one machine's log; nothing sends it
 * anywhere by itself.
 */

export type LogState = "connecting" | "connected" | "reconnecting" | "failed" | "offline";

export interface LogEntry {
  readonly atMs: number;
  readonly state: LogState;
  /** What the state said, in plain English; already redacted. */
  readonly detail: string;
}

/** Entries kept per machine, oldest dropped first. */
export const MAX_ENTRIES = 100;

/** The snapshot key a machine's log is saved under (src/data snapshots: per server, wiped by forget and Clear cache). */
export const LOG_SNAPSHOT_KEY = "settings.connection-log";

const STAGE_TEXT: Readonly<Record<string, string>> = {
  mesh: "reaching it over Noli Mesh",
  handshake: "checking its identity",
  starting_server: "starting the server",
  upgrading_database: "upgrading the database",
  waiting_for_previous_server: "waiting for the previous server to stop",
};

/** A connect stage in words; an unknown one is named as reported. */
export function stageText(stage: string): string {
  return STAGE_TEXT[stage] ?? stage.replaceAll("_", " ");
}

function seconds(ms: number): string {
  return ms < 1000 ? "under a second" : `${Math.round(ms / 1000)} s`;
}

const ADDRESS = "[redacted address]";
const HOST = "[redacted host]";
const IPV4 = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}`;
const HEX = "[0-9a-f]{1,4}";
/** What may follow an IPv6 "::": more groups, or groups and an IPv4 address (`::ffff:100.64.0.1`). */
const V6_TAIL = String.raw`(?:${HEX}:){0,5}${IPV4}|${HEX}(?::${HEX}){0,6}`;
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/** A host name of one or more labels. */
const NAME = String.raw`${LABEL}(?:\.${LABEL})*`;
/** A host name of two or more labels. */
const DOTTED = String.raw`${LABEL}(?:\.${LABEL})+`;
/** Where a name starts and ends: not inside a longer word, name or number. */
const BEFORE = String.raw`(?<![\w.-])`;
const AFTER = String.raw`(?![\w-]|\.\w)`;

/**
 * The dotted error codes the facade and this app report. They look like
 * two-label host names, so they're kept by name, not by shape, wherever a
 * host would be redacted.
 */
const KNOWN_CODES: Readonly<Record<string, true>> = {
  "connection.closed": true,
  "feature.unsupported": true,
  "machine.offline": true,
  "machine.unknown": true,
  "mesh.denied": true,
  "mesh.offline": true,
  "mesh.unavailable": true,
  "mesh.unreachable": true,
  "revision.stale": true,
  "stream.open_failed": true,
  "streams.limit": true,
};

/** A host marker for `name`, or `kept` when `name` is a known error code. */
function host(name: string, kept: string): string {
  return KNOWN_CODES[name.toLowerCase()] ? kept : HOST;
}

/**
 * Where a machine is on the network, as a reason may spell it. Addresses:
 * IPv4 and IPv6 (bracketed, with a port, or with a zone). Host names, of
 * any top-level domain: in an endpoint (`host:port`, `scheme://host`), after
 * dial, lookup, connect or host, and any name of three or more labels. A log
 * only needs to say what went wrong, and an export may be shared, so none
 * of them are kept.
 */
const ADDRESS_RULES: readonly (readonly [
  RegExp,
  (match: string, ...groups: string[]) => string,
])[] = [
  // [v6]:port first, so its brackets and port go with it.
  [/\[[0-9a-f:.]*:[0-9a-f:.]*(?:%[\w.-]+)?\](?::\d{1,5})?/gi, () => ADDRESS],
  // IPv6, full (seven colons) or compressed ("::" with a group on either side),
  // with an IPv4 tail or a zone.
  [
    new RegExp(
      String.raw`(?<![0-9a-f:])(?:(?:${HEX}:){7}${HEX}|${HEX}(?::${HEX}){0,6}::(?:${V6_TAIL})?|::(?:${V6_TAIL}))(?:%[\w.-]+)?(?![0-9a-f:])`,
      "gi",
    ),
    () => ADDRESS,
  ],
  [new RegExp(String.raw`(?<![\d.])${IPV4}(?::\d{1,5})?(?![\d.]*\d)`, "g"), () => ADDRESS],
  // scheme://[user@]host[:port]
  [
    new RegExp(String.raw`\b([a-z][a-z0-9+.-]*://)(?:[^\s/@]+@)?${NAME}(?::\d{1,5})?`, "gi"),
    (_match, scheme) => `${scheme}${HOST}`,
  ],
  // host:port, the host with at least one letter (so 12:00:00 is a time).
  [
    new RegExp(String.raw`${BEFORE}(?=[\w.-]*[a-z])(${NAME}):\d{1,5}(?!\d|[:.]\d)`, "gi"),
    (match, name) => host(name, match),
  ],
  // dial tcp studio.fr, lookup nas.ca, connect to studio.network, host x.codes
  [
    new RegExp(
      String.raw`\b(dial(?:\s+(?:tcp|udp)[46]?)?|lookup|connect(?:\s+to)?|host)(\s+)(${DOTTED})${AFTER}`,
      "gi",
    ),
    (_match, word, space, name) => `${word}${space}${host(name, name)}`,
  ],
  // Any name of three or more labels whose last label has a letter (not a version).
  [
    new RegExp(String.raw`${BEFORE}${LABEL}(?:\.${LABEL}){2,}${AFTER}`, "gi"),
    (match) =>
      /[a-z]/i.test(match.slice(match.lastIndexOf(".") + 1)) ? host(match, match) : match,
  ],
];

/** `text` without the network addresses and host names it names. */
export function redactAddresses(text: string): string {
  let redacted = text;
  for (const [pattern, replace] of ADDRESS_RULES) {
    redacted = redacted.replace(pattern, (match, ...groups: unknown[]) =>
      replace(match, ...groups.filter((group): group is string => typeof group === "string")),
    );
  }
  return redacted;
}

/** What a log may keep of a reason: no secrets and no network addresses. */
function scrub(text: string): string {
  return redactAddresses(redactSecrets(text));
}

/** One connection state as a log entry's state and text. */
export function describeConnection(connection: ServerConnection): Omit<LogEntry, "atMs"> {
  switch (connection.state) {
    case "offline":
      return { state: "offline", detail: "Noli Mesh isn't connected on this phone." };
    case "connecting":
      return {
        state: "connecting",
        detail: `Connecting: ${stageText(connection.stage)} (attempt ${connection.attempt}).`,
      };
    case "connected":
      return { state: "connected", detail: "Connected." };
    case "reconnecting":
      return {
        state: "reconnecting",
        detail: scrub(
          `${connection.reason || connection.code} [${connection.code}]. Trying again in ${seconds(connection.retryInMs)} (attempt ${connection.attempt}).`,
        ),
      };
    case "failed":
      return {
        state: "failed",
        detail: scrub(`${connection.reason || connection.code} [${connection.code}].`),
      };
  }
}

/**
 * Appends `entry` unless it repeats the newest one; keeps the newest
 * MAX_ENTRIES. `repeat` keeps a repeat too: the first entry of a launch is
 * this launch's evidence, even when an earlier launch ended the same way.
 */
export function appendEntry(
  entries: readonly LogEntry[],
  entry: LogEntry,
  repeat = false,
): readonly LogEntry[] {
  const last = entries.at(-1);
  if (!repeat && last && last.state === entry.state && last.detail === entry.detail) {
    return entries;
  }
  const next = [...entries, entry];
  return next.length > MAX_ENTRIES ? next.slice(next.length - MAX_ENTRIES) : next;
}

/** Saved entries, or none when the value isn't a log this build wrote. */
export function parseEntries(value: unknown): readonly LogEntry[] {
  if (!Array.isArray(value)) return [];
  const states: readonly string[] = [
    "connecting",
    "connected",
    "reconnecting",
    "failed",
    "offline",
  ];
  return value
    .filter(
      (entry): entry is LogEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as LogEntry).atMs === "number" &&
        states.includes((entry as LogEntry).state) &&
        typeof (entry as LogEntry).detail === "string",
    )
    .slice(-MAX_ENTRIES);
}

export interface Reachability {
  /** When this phone last saw the machine connected, if it ever did. */
  readonly lastConnectedMs: number | null;
  /**
   * When the current run of not-connected states began, if it began while
   * this app was running and after a connection: a run carried over from an
   * earlier launch says nothing about when the machine went away.
   */
  readonly unreachableSinceMs: number | null;
}

export function reachability(entries: readonly LogEntry[], sessionStartMs: number): Reachability {
  let lastConnectedMs: number | null = null;
  let runStart: number | null = null;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.state === "connected") {
      lastConnectedMs = entry.atMs;
      break;
    }
    runStart = entry.atMs;
  }
  const unreachableSinceMs =
    runStart !== null && lastConnectedMs !== null && lastConnectedMs >= sessionStartMs
      ? runStart
      : null;
  return { lastConnectedMs, unreachableSinceMs };
}

/**
 * One machine's log as plain text for the share sheet. Secrets and network
 * addresses are redacted again as a backstop, for entries an older build
 * saved.
 */
export function exportText(
  machine: { readonly label: string; readonly machineId: string },
  entries: readonly LogEntry[],
  nowMs: number,
): string {
  const lines = [
    `Noli connection log for ${machine.label} (${machine.machineId.slice(0, 12)})`,
    `Exported ${new Date(nowMs).toISOString()} from this phone. It holds no keys, tokens, addresses or messages.`,
    "",
    ...entries.map(
      (entry) => `${new Date(entry.atMs).toISOString()}  ${entry.state}  ${entry.detail}`,
    ),
  ];
  return scrub(lines.join("\n"));
}

/** Where a machine's log is saved; the data layer's per-server snapshots in the app. */
export interface LogStore {
  load(machineId: string): Promise<unknown>;
  save(machineId: string, entries: readonly LogEntry[]): Promise<void>;
}

/**
 * Every paired machine's log, fed by the data layer's server list while the
 * app runs. Per machine, saving is serial: the saved log is read once, before
 * the first entry of this launch is added to it. That first entry is always
 * kept, so a launch that sees a machine connected has its own evidence of it
 * even when the saved log already ended connected.
 */
export class ConnectionLog {
  private readonly logs = new Map<string, readonly LogEntry[]>();
  private readonly lanes = new Map<string, Promise<void>>();
  /** Bumped by forget and clear: queued work of an earlier generation is dropped. */
  private readonly generations = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;

  constructor(
    private readonly store: LogStore,
    private readonly now: () => number,
    readonly sessionStartMs: number = now(),
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Changes whenever any machine's log does (for useSyncExternalStore). */
  getRevision = (): number => this.revision;

  entries(machineId: string): readonly LogEntry[] {
    return this.logs.get(machineId) ?? [];
  }

  /**
   * Records each server's connection when it differs from the newest entry,
   * and forgets machines that left the list (forgotten, or a reset phone).
   */
  observe(servers: readonly ServerEntry[]): void {
    const atMs = this.now();
    const present = new Set<string>();
    for (const server of servers) {
      present.add(server.machineId);
      const described = describeConnection(server.connection);
      const last = this.logs.get(server.machineId)?.at(-1);
      if (last && last.state === described.state && last.detail === described.detail) continue;
      this.record(server.machineId, { atMs, ...described });
    }
    for (const machineId of new Set([...this.logs.keys(), ...this.lanes.keys()])) {
      if (!present.has(machineId)) this.forget(machineId);
    }
  }

  /** Drops a machine's log from memory; its saved copy goes with the server's data. */
  forget(machineId: string): void {
    this.generations.set(machineId, (this.generations.get(machineId) ?? 0) + 1);
    this.lanes.delete(machineId);
    if (this.logs.delete(machineId)) this.publish();
  }

  /**
   * Drops every machine's log from memory after Clear cache committed (the
   * saved copies went with it). Queued saves are dropped with them, so no
   * entry from before the clear is saved again; the next change starts a
   * new log.
   */
  clear(): void {
    for (const machineId of new Set([...this.logs.keys(), ...this.lanes.keys()])) {
      this.generations.set(machineId, (this.generations.get(machineId) ?? 0) + 1);
    }
    this.lanes.clear();
    this.logs.clear();
    this.publish();
  }

  /** Settles once every queued save has (for tests and orderly shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.lanes.values()]);
  }

  private record(machineId: string, entry: LogEntry): void {
    const generation = this.generations.get(machineId) ?? 0;
    const current = () => (this.generations.get(machineId) ?? 0) === generation;
    const lane = (this.lanes.get(machineId) ?? Promise.resolve())
      .then(async () => {
        if (!current()) return;
        let entries = this.logs.get(machineId);
        const loaded = entries === undefined;
        if (entries === undefined) {
          entries = parseEntries(await this.store.load(machineId));
          if (!current()) return;
        }
        const next = appendEntry(entries, entry, loaded);
        this.logs.set(machineId, next);
        this.publish();
        if (next !== entries) await this.store.save(machineId, next);
      })
      .catch(this.onError);
    this.lanes.set(machineId, lane);
  }

  private publish(): void {
    this.revision += 1;
    for (const listener of this.listeners) listener();
  }
}
