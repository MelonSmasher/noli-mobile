import type { OmpUpdate, ServerInfo } from "@melonsmasher/noli-contracts";

/**
 * A machine's `ServerInfo` as read-only diagnostics: what
 * runs there and which versions it speaks. Nothing here changes the
 * machine; updates and setup happen in its Noli desktop app.
 */
export interface InfoRow {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}

const PHASE: Readonly<Record<string, string>> = {
  preparing: "preparing the update",
  downloading: "downloading the update",
  installing: "installing the update",
  verifying: "verifying the update",
  pending_activation: "waiting to activate the update",
};

/** An update check's result as desktop's Machines settings word it. */
export function updateText(update: OmpUpdate | undefined): string {
  if (!update) return "Not reported";
  const current = update.current_version ?? "Version not reported";
  if (update.checking) return `${current}, checking for updates`;
  if (update.updating) return `${current}, ${(update.phase && PHASE[update.phase]) || "updating"}`;
  if (update.error) {
    return `${current}, ${update.error_kind === "check" ? "update check failed" : "update failed"}: ${update.error}`;
  }
  if (update.available_version) return `${current}, ${update.available_version} available`;
  if (update.checked_ms) return `${current}, up to date`;
  return current;
}

export function versionRows(info: ServerInfo): readonly InfoRow[] {
  const protocol = [
    `wire ${info.wire_version}`,
    `UI API ${info.ui_api_version}`,
    `agent protocol ${info.agent_protocol_version}`,
    ...(info.context_reference_api === undefined
      ? []
      : [`context references ${info.context_reference_api}`]),
  ].join(" · ");
  return [
    { label: "Noli", value: info.server_version, mono: true },
    { label: "Protocols", value: protocol, mono: true },
    { label: "Machine", value: `${info.hostname} · ${info.os} ${info.arch}`, mono: true },
    {
      label: "Database",
      value: `schema ${info.database.schema_version} · position ${info.database.head}`,
      mono: true,
    },
  ];
}

export function agentRows(info: ServerInfo): readonly InfoRow[] {
  const agents = info.agents.map((agent): InfoRow => {
    const state =
      agent.state === "available"
        ? (agent.version ?? "Available")
        : agent.state === "not_installed"
          ? "Not installed"
          : `Doesn't start: ${agent.detail}`;
    return { label: agent.name, value: state };
  });
  return [
    ...agents,
    { label: "Oh My Pi updates", value: updateText(info.omp_setup.update) },
    { label: "Noli plugin", value: updateText(info.omp_setup.bridge_update) },
  ];
}

export function connectionRows(info: ServerInfo): readonly InfoRow[] {
  const forges = info.forges.map((forge) => {
    const accounts = forge.accounts.length;
    return `${new URL(forge.origin.web_base).host} (${accounts} account${accounts === 1 ? "" : "s"})`;
  });
  const catalogs = Object.values(info.model_catalogs).flatMap((catalog) =>
    catalog ? [catalog] : [],
  );
  const models = catalogs.reduce((count, catalog) => count + catalog.models.length, 0);
  const failed = catalogs.flatMap((catalog) => (catalog.error ? [catalog.error] : []));
  return [
    { label: "Forges", value: forges.length > 0 ? forges.join(", ") : "None signed in" },
    {
      label: "Models",
      value:
        failed.length > 0
          ? `${models} listed; refresh failed: ${failed.join("; ")}`
          : `${models} listed`,
    },
  ];
}
