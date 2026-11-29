import type { ServerInfo } from "@melonsmasher/noli-contracts";

import type { ServerConnection } from "../../data";
import { agoText, lastKnown } from "./format";

export type HealthTone = "ok" | "warn" | "bad" | "muted";

export interface HealthRow {
  readonly label: string;
  readonly value: string;
  readonly tone?: HealthTone;
  readonly mono?: boolean;
}

export interface HealthSection {
  readonly title: string;
  readonly rows: readonly HealthRow[];
}

/**
 * Connection wording: a sleeping or offline host is never shown as stopped,
 * and failure codes stay verbatim (changed key, revoked, incompatible …).
 */
export function connectionRow(connection: ServerConnection): HealthRow {
  switch (connection.state) {
    case "connected":
      return { label: "Connection", value: `Connected · ${connection.method}`, tone: "ok" };
    case "connecting":
      return { label: "Connection", value: "Connecting", tone: "muted" };
    case "reconnecting":
      return {
        label: "Connection",
        value: `Reconnecting · ${connection.reason || connection.code}`,
        tone: "warn",
      };
    case "failed":
      return { label: "Connection", value: `Failed · ${connection.code}`, tone: "bad" };
    case "offline":
      return { label: "Connection", value: "Offline · waiting for the machine", tone: "muted" };
  }
}

/**
 * Machine health limited to what the server reports: versions, setup,
 * providers, database, forges, model catalogs, connection and freshness. No
 * CPU, memory or disk source exists, so none is shown.
 */
export function machineHealth(input: {
  info: ServerInfo | null;
  connection: ServerConnection;
  source: "none" | "cache" | "live";
  savedMs: number | null;
  now: number;
}): HealthSection[] {
  const { info, connection, source, savedMs, now } = input;
  // `source` says where the value came from; it stays "live" after a
  // disconnect, so only a connected machine's live value is current.
  const freshness: HealthRow =
    source === "live" && connection.state === "connected"
      ? { label: "Data", value: "Live", tone: "ok" }
      : savedMs != null
        ? { label: "Data", value: lastKnown(savedMs, now), tone: "warn" }
        : { label: "Data", value: "Not received yet", tone: "muted" };
  const sections: HealthSection[] = [
    { title: "Connection", rows: [connectionRow(connection), freshness] },
  ];
  if (!info) return sections;

  sections.push({
    title: "Versions",
    rows: [
      { label: "Server", value: info.server_version, mono: true },
      { label: "Wire protocol", value: String(info.wire_version), mono: true },
      { label: "UI API", value: String(info.ui_api_version), mono: true },
      { label: "Agent protocol", value: String(info.agent_protocol_version), mono: true },
      {
        label: "Context reference API",
        value:
          info.context_reference_api == null ? "Not reported" : String(info.context_reference_api),
        mono: info.context_reference_api != null,
      },
      { label: "Platform", value: `${info.os} · ${info.arch}`, mono: true },
      { label: "Running since", value: agoText(info.started_ms, now) },
    ],
  });

  sections.push({
    title: "Database",
    rows: [
      { label: "Schema", value: String(info.database.schema_version), mono: true },
      { label: "Journal head", value: String(info.database.head), mono: true },
    ],
  });

  const omp = info.omp_setup;
  const ompRows: HealthRow[] = [];
  if (omp.install) {
    ompRows.push({
      label: "Install",
      value: omp.install.error
        ? `Failed · ${omp.install.error}`
        : `In progress · ${omp.install.step}`,
      tone: omp.install.error ? "bad" : "warn",
    });
  }
  for (const [label, update] of [
    ["OMP", omp.update],
    ["Bridge", omp.bridge_update],
  ] as const) {
    if (!update) continue;
    const current = update.current_version ?? "Not installed";
    const value = update.error
      ? `${current} · update check failed`
      : update.updating
        ? `${current} · updating`
        : update.available_version && update.available_version !== update.current_version
          ? `${current} · ${update.available_version} available`
          : current;
    ompRows.push({ label, value, tone: update.error ? "warn" : undefined, mono: true });
  }
  if (ompRows.length) sections.push({ title: "OMP setup", rows: ompRows });

  if (info.agents.length) {
    sections.push({
      title: "Agents",
      rows: info.agents.map((agent) => ({
        label: agent.name,
        value:
          agent.state === "available"
            ? (agent.version ?? "Available")
            : agent.state === "not_installed"
              ? "Not installed"
              : `Problem · ${agent.detail}`,
        tone: agent.state === "available" ? "ok" : agent.state === "error" ? "bad" : "muted",
      })),
    });
  }

  const forgeRows = info.forges.flatMap((forge) =>
    forge.accounts.length
      ? forge.accounts.map<HealthRow>((account) => ({
          label: `${forge.origin.provider === "github" ? "GitHub" : "GitLab"} · ${account.login}`,
          value:
            account.state === "ready"
              ? "Ready"
              : account.state === "needs_sign_in"
                ? "Needs sign-in"
                : "Revoked",
          tone: account.state === "ready" ? "ok" : "warn",
        }))
      : [{ label: forge.origin.rest_base, value: "No account", tone: "muted" as const }],
  );
  if (forgeRows.length) sections.push({ title: "Forges", rows: forgeRows });

  const catalogs = Object.entries(info.model_catalogs).flatMap(([profile, catalog]) =>
    catalog ? [{ profile, catalog }] : [],
  );
  if (catalogs.length) {
    sections.push({
      title: "Model catalogs",
      rows: catalogs.map(({ profile, catalog }) => ({
        label: profile,
        value: catalog.error
          ? `Error · ${catalog.error}`
          : `${catalog.models.length} models${catalog.refreshing ? " · refreshing" : ""}${
              catalog.fetched_ms ? ` · fetched ${agoText(catalog.fetched_ms, now)}` : ""
            }`,
        tone: catalog.error ? "bad" : undefined,
      })),
    });
  }

  sections.push({
    title: "Tools",
    rows: [{ label: "Last detected", value: agoText(info.checked_ms, now) }],
  });
  return sections;
}
