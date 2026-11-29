import type { ServerEntry } from "../../data";
import {
  appendEntry,
  ConnectionLog,
  describeConnection,
  exportText,
  type LogEntry,
  type LogStore,
  MAX_ENTRIES,
  parseEntries,
  reachability,
  redactAddresses,
} from "./connection-log";

const server = (connection: ServerEntry["connection"], machineId = "mac"): ServerEntry => ({
  machineId,
  label: "studio",
  connection,
  serverId: null,
  features: [],
  lastFeatures: [],
  online: true,
  connectionGeneration: 1,
  cachedAtMs: null,
});

class MemoryStore implements LogStore {
  readonly saved = new Map<string, unknown>();
  async load(machineId: string) {
    return this.saved.get(machineId) ?? null;
  }
  async save(machineId: string, entries: readonly LogEntry[]) {
    this.saved.set(machineId, entries);
  }
}

describe("describeConnection", () => {
  it("names the stage, the reason, the retry and the attempt", () => {
    expect(describeConnection({ state: "connecting", attempt: 2, stage: "handshake" })).toEqual({
      state: "connecting",
      detail: "Connecting: checking its identity (attempt 2).",
    });
    expect(
      describeConnection({
        state: "reconnecting",
        attempt: 3,
        code: "server_unreachable",
        reason: "no route to host",
        retryInMs: 8000,
      }).detail,
    ).toBe("no route to host [server_unreachable]. Trying again in 8 s (attempt 3).");
  });

  it("keeps no credential a reason carries", () => {
    const { detail } = describeConnection({
      state: "failed",
      code: "session_revoked",
      reason: "grant nodekey:0123456789abcdef0123456789abcdef revoked by Bearer abcdefghijklmnop",
    });
    expect(detail).not.toMatch(/0123456789abcdef|abcdefghijklmnop/);
    expect(detail).toMatch(/\[redacted tailscale key\].*\[redacted token\]/);
  });

  it("keeps Mesh Core's refusal code, which looks like a host name", () => {
    const { state, detail } = describeConnection({
      state: "failed",
      code: "mesh.denied",
      reason: "the paired server refused this phone",
    });
    expect(state).toBe("failed");
    expect(detail).toBe("the paired server refused this phone [mesh.denied].");
  });

  it("keeps no address or host name a reason carries, and keeps the error code", () => {
    const { detail } = describeConnection({
      state: "reconnecting",
      attempt: 2,
      code: "mesh.unavailable",
      reason:
        "dial tcp 100.64.0.12:443 via [fd7a:115c:a1e0::12]:41641, fe80::1%en0 and " +
        "fd7a:115c:a1e0:ab12:4843:cd96:6258:b240 to studio.example.ts.net:443, studio.fr:443: " +
        "connect: refused; lookup nas.ca: no such host; connect to box.home.network; " +
        "https://relay.codes/derp",
      retryInMs: 2000,
    });
    expect(detail).toBe(
      "dial tcp [redacted address] via [redacted address], [redacted address] and " +
        "[redacted address] to [redacted host], [redacted host]: connect: refused; " +
        "lookup [redacted host]: no such host; connect to [redacted host]; " +
        "https://[redacted host]/derp [mesh.unavailable]. Trying again in 2 s (attempt 2).",
    );
  });
});

describe("redactAddresses", () => {
  it("leaves error codes, versions and times alone", () => {
    const text =
      "mesh.unavailable [capability/feature.unsupported] at 2026-10-19T12:00:00.000Z, wire 1.0.0, " +
      "retry:: soon; no route to host; host is down";
    expect(redactAddresses(text)).toBe(text);
  });

  it("keeps a known code where a host name would go, and nothing else", () => {
    expect(redactAddresses("dial mesh.unavailable; dial studio.fr; host machine.offline")).toBe(
      "dial mesh.unavailable; dial [redacted host]; host machine.offline",
    );
  });

  it("removes host names of any top-level domain in an endpoint", () => {
    for (const name of ["studio.fr", "nas.ca", "box.network", "relay.codes", "localhost"]) {
      expect(redactAddresses(`refused by ${name}:443.`)).toBe("refused by [redacted host].");
    }
    expect(redactAddresses("via wss://user@box.network:8443/x")).toBe(
      "via wss://[redacted host]/x",
    );
  });

  it("removes IPv4-mapped IPv6 and loopback spellings", () => {
    expect(redactAddresses("from ::ffff:100.64.0.12 and ::1.")).toBe(
      "from [redacted address] and [redacted address].",
    );
  });
});

describe("appendEntry", () => {
  const entry = (atMs: number, detail = "Connected."): LogEntry => ({
    atMs,
    state: "connected",
    detail,
  });

  it("skips a repeat of the newest entry and keeps the newest MAX_ENTRIES", () => {
    const one = appendEntry([], entry(1));
    expect(appendEntry(one, entry(2))).toBe(one);
    let log: readonly LogEntry[] = [];
    for (let index = 0; index < MAX_ENTRIES + 5; index += 1) {
      log = appendEntry(log, entry(index, `Connected ${index}.`));
    }
    expect(log).toHaveLength(MAX_ENTRIES);
    expect(log[0]?.atMs).toBe(5);
  });

  it("reads back only entries this build wrote", () => {
    expect(parseEntries("nonsense")).toEqual([]);
    expect(
      parseEntries([entry(1), { atMs: "x" }, { atMs: 2, state: "asleep", detail: "" }]),
    ).toEqual([entry(1)]);
  });
});

describe("reachability", () => {
  const SESSION = 1000;
  const log: LogEntry[] = [
    { atMs: 1100, state: "connected", detail: "Connected." },
    { atMs: 1500, state: "reconnecting", detail: "a" },
    { atMs: 1600, state: "reconnecting", detail: "b" },
  ];

  it("dates a drop seen in this run from its first failed attempt", () => {
    expect(reachability(log, SESSION)).toEqual({ lastConnectedMs: 1100, unreachableSinceMs: 1500 });
  });

  it("doesn't date a drop carried over from an earlier launch", () => {
    expect(reachability(log, 1200)).toEqual({ lastConnectedMs: 1100, unreachableSinceMs: null });
  });

  it("has nothing to say about a machine never reached, or one connected now", () => {
    expect(reachability(log.slice(1), SESSION)).toEqual({
      lastConnectedMs: null,
      unreachableSinceMs: null,
    });
    expect(reachability(log.slice(0, 1), SESSION).unreachableSinceMs).toBeNull();
  });
});

describe("ConnectionLog", () => {
  it("records changes per machine, after what an earlier launch saved", async () => {
    const store = new MemoryStore();
    store.saved.set("mac", [{ atMs: 1, state: "connected", detail: "Connected." }]);
    let now = 10;
    const log = new ConnectionLog(store, () => now, now);
    log.observe([
      server({ state: "connected", method: "k", serverId: "s", sessionId: "1", features: [] }),
    ]);
    await log.idle();
    // This launch's first observation is kept even though it repeats the saved end.
    expect(log.entries("mac").map((entry) => entry.atMs)).toEqual([1, 10]);
    now = 20;
    log.observe([server({ state: "connecting", attempt: 1, stage: "mesh" })]);
    log.observe([server({ state: "connecting", attempt: 1, stage: "mesh" })]);
    await log.idle();
    expect(log.entries("mac").map((entry) => [entry.atMs, entry.state])).toEqual([
      [1, "connected"],
      [10, "connected"],
      [20, "connecting"],
    ]);
    expect(store.saved.get("mac")).toEqual(log.entries("mac"));
  });

  it("dates a drop after a restart whose saved log already ended connected", async () => {
    const store = new MemoryStore();
    store.saved.set("mac", [{ atMs: 1, state: "connected", detail: "Connected." }]);
    let now = 100;
    const log = new ConnectionLog(store, () => now, now);
    log.observe([
      server({ state: "connected", method: "k", serverId: "s", sessionId: "1", features: [] }),
    ]);
    await log.idle();
    now = 160;
    log.observe([
      server({
        state: "reconnecting",
        attempt: 1,
        code: "server_unreachable",
        reason: "refused",
        retryInMs: 1000,
      }),
    ]);
    await log.idle();
    expect(reachability(log.entries("mac"), log.sessionStartMs)).toEqual({
      lastConnectedMs: 100,
      unreachableSinceMs: 160,
    });
  });

  it("forgets every log on clear, and a save queued before it never lands", async () => {
    const store = new MemoryStore();
    store.saved.set("mac", [{ atMs: 1, state: "failed", detail: "old [x]." }]);
    let now = 10;
    const log = new ConnectionLog(store, () => now, now);
    log.observe([
      server({ state: "connected", method: "k", serverId: "s", sessionId: "1", features: [] }),
    ]);
    await log.idle();
    // Clear cache: the store's copy goes while a change is still queued.
    store.saved.clear();
    now = 20;
    log.observe([server({ state: "connecting", attempt: 1, stage: "mesh" })]);
    log.clear();
    expect(log.entries("mac")).toEqual([]);
    await log.idle();
    expect(store.saved.size).toBe(0);
    // The next change starts a new log with nothing from before the clear.
    now = 30;
    log.observe([
      server({ state: "connected", method: "k", serverId: "s", sessionId: "1", features: [] }),
    ]);
    await log.idle();
    expect(log.entries("mac")).toEqual([{ atMs: 30, state: "connected", detail: "Connected." }]);
    expect(store.saved.get("mac")).toEqual(log.entries("mac"));
  });

  it("drops a machine that left the list and ignores its queued work", async () => {
    const store = new MemoryStore();
    const log = new ConnectionLog(store, () => 5, 0);
    log.observe([server({ state: "offline" }), server({ state: "offline" }, "pc")]);
    log.observe([server({ state: "offline" }, "pc")]);
    await log.idle();
    expect(log.entries("mac")).toEqual([]);
    expect(log.entries("pc")).toHaveLength(1);
  });
});

describe("exportText", () => {
  it("names the machine and lists each entry with its time", () => {
    const text = exportText(
      { label: "studio", machineId: "a".repeat(64) },
      [
        {
          atMs: Date.parse("2026-10-19T12:00:00Z"),
          state: "failed",
          detail: "revoked [session_revoked].",
        },
      ],
      Date.parse("2026-10-19T13:00:00Z"),
    );
    expect(text).toContain("Noli connection log for studio (aaaaaaaaaaaa)");
    expect(text).toContain("2026-10-19T12:00:00.000Z  failed  revoked [session_revoked].");
  });

  it("removes addresses an older build saved", () => {
    const text = exportText(
      { label: "studio", machineId: "a".repeat(64) },
      [
        {
          atMs: Date.parse("2026-10-19T12:00:00Z"),
          state: "reconnecting",
          detail:
            "refused by 100.64.0.12:443, fd7a:115c:a1e0::12 and studio.tail1234.ts.net; " +
            "dial tcp studio.fr:443; lookup nas.ca; connect to box.network; https://relay.codes [mesh.unavailable].",
        },
      ],
      Date.parse("2026-10-19T13:00:00Z"),
    );
    expect(text).not.toMatch(
      /100\.64|fd7a|tail1234|ts\.net|studio\.fr|nas\.ca|box\.network|relay\.codes/,
    );
    expect(text).toContain(
      "refused by [redacted address], [redacted address] and [redacted host]; " +
        "dial tcp [redacted host]; lookup [redacted host]; connect to [redacted host]; " +
        "https://[redacted host] [mesh.unavailable].",
    );
  });
});
