import type { ServerInfo } from "@melonsmasher/noli-contracts";

import { connectionRow, machineHealth } from "./health";
import { HOUR, NOW } from "./__fixtures__/usage";

const info = {
  agent_protocol_version: 1,
  agents: [
    { id: "omp", name: "OMP", state: "available", detail: "", version: "18.8.6" },
    { id: "codex", name: "Codex", state: "not_installed", detail: "" },
  ],
  arch: "aarch64",
  checked_ms: NOW - 5 * 60_000,
  context_reference_api: 1,
  database: { head: 1234, schema_version: 1 },
  forges: [],
  home: "/Users/sam",
  hostname: "workstation",
  model_catalogs: {
    default: { models: [], refreshing: false, roles: [], fetched_ms: NOW - HOUR },
  },
  omp_setup: {
    update: { can_update: false, checking: false, updating: false, current_version: "18.8.6" },
  },
  os: "macos",
  server_id: "srv-1",
  server_version: "0.1.0",
  started_ms: NOW - 2 * HOUR,
  ui_api_version: 1,
  wire_version: 1,
} as ServerInfo;

it("reports what the server reports and nothing it does not", () => {
  const sections = machineHealth({
    info,
    connection: {
      state: "connected",
      method: "direct",
      serverId: "srv-1",
      sessionId: "session-1",
      features: [],
    },
    source: "live",
    savedMs: null,
    now: NOW,
  });
  expect(sections.map((section) => section.title)).toEqual([
    "Connection",
    "Versions",
    "Database",
    "OMP setup",
    "Agents",
    "Model catalogs",
    "Tools",
  ]);
  const rows = sections.flatMap((section) => section.rows);
  expect(rows.find((row) => row.label === "Server")?.value).toBe("0.1.0");
  expect(rows.find((row) => row.label === "Context reference API")?.value).toBe("1");
  expect(rows.find((row) => row.label === "Codex")?.value).toBe("Not installed");
  // No host CPU, memory or disk source exists, so none is invented.
  expect(rows.some((row) => /cpu|memory|disk/i.test(row.label))).toBe(false);
});

it("offline shows last-known data with its age and never 'stopped'", () => {
  const sections = machineHealth({
    info,
    connection: { state: "offline" },
    source: "cache",
    savedMs: NOW - 10 * 60_000,
    now: NOW,
  });
  const [connection] = sections;
  expect(connection!.rows.map((row) => row.value)).toEqual([
    "Offline · waiting for the machine",
    "Last known · 10 min ago",
  ]);
  expect(JSON.stringify(sections)).not.toMatch(/stopped/i);
});

it("keeps failure codes verbatim and distinct from retries", () => {
  expect(
    connectionRow({ state: "failed", code: "peer.key_changed", reason: "Key changed" }),
  ).toEqual({
    label: "Connection",
    value: "Failed · peer.key_changed",
    tone: "bad",
  });
  expect(
    connectionRow({
      state: "reconnecting",
      attempt: 1,
      code: "timeout",
      reason: "Timed out",
      retryInMs: 1000,
    }).tone,
  ).toBe("warn");
});

it("without any server info shows only the connection", () => {
  expect(
    machineHealth({
      info: null,
      connection: { state: "connecting", attempt: 1, stage: "mesh" },
      source: "none",
      savedMs: null,
      now: NOW,
    }),
  ).toHaveLength(1);
});

it("a value received live and kept after a disconnect is last known, not live", () => {
  for (const connection of [
    { state: "offline" } as const,
    {
      state: "reconnecting",
      attempt: 1,
      code: "timeout",
      reason: "Timed out",
      retryInMs: 1000,
    } as const,
    { state: "connecting", attempt: 2, stage: "handshake" } as const,
  ]) {
    const [section] = machineHealth({
      info,
      connection,
      source: "live",
      savedMs: NOW - 10 * 60_000,
      now: NOW,
    });
    expect(section!.rows[1]).toEqual({
      label: "Data",
      value: "Last known · 10 min ago",
      tone: "warn",
    });
  }
});
