/**
 * The server commands no mobile route may send:
 * server and fleet configuration, OMP installation and identity sync,
 * gateway and forge administration, diagnostics capture and revoking other
 * controllers. A paired phone holds every scope today, so this boundary is
 * the app's own; MelonSmasher/noli#105 will enforce the same set on the server.
 *
 * src/features/settings/server-boundary.test.ts checks every command the
 * app's source sends against it.
 */

/** Commands excluded whatever their request. */
export const EXCLUDED_COMMANDS: Readonly<Record<string, string>> = {
  "settings.patch": "server settings",
  "preferences.apply": "server preferences",
  "omp.install": "OMP installation",
  "omp.update": "OMP update",
  "omp.sync_identity": "OMP identity sync",
  "omp.sync_exchange": "OMP identity sync",
  "bridge.update": "Noli plugin update",
  "gateway.sync": "gateway replication",
  "forge.login": "forge sign-in",
  "tasks.watch_allowlist": "Tasks watch allowlist",
  "diagnostics.get": "server diagnostics",
  "diagnostics.export": "server diagnostics",
  "diagnostics.capture": "server diagnostics",
  "access.revoke": "revoking controllers",
};

/**
 * Commands whose request names an operation, with the operations that are
 * excluded (`op`, or `action` for schedules). `"*"` excludes every operation
 * not listed in `allowed`.
 */
export const EXCLUDED_OPERATIONS: Readonly<
  Record<
    string,
    {
      readonly key: "op" | "action";
      readonly excluded: readonly string[];
      readonly allowed?: readonly string[];
      readonly what: string;
    }
  >
> = {
  "omp.control": {
    key: "action",
    what: "OMP control",
    excluded: ["*"],
    allowed: ["settings"],
  },
  gateway: {
    key: "op",
    what: "gateway administration",
    excluded: [
      "pricing.set",
      "pricing.refresh",
      "accounts.update",
      "accounts.remove",
      "accounts.check_now",
      "login.start",
      "login.cancel",
      "login.providers",
      "keys.add",
      "keys.check",
      "compatible.get",
      "compatible.set",
      "policy.set",
      "policy.resolve",
      "fleet.grant",
      "fleet.grants",
      "fleet.replica",
      "fleet.replicas",
      "fleet.revoke",
    ],
  },
  forge: {
    key: "op",
    what: "forge account administration",
    excluded: ["*"],
    allowed: ["cache_context"],
  },
  "forge.approvals": { key: "op", what: "forge approval grants", excluded: ["issue_grant"] },
  "forge.mutations": {
    key: "op",
    what: "forge mutation preparation",
    excluded: ["prepare", "reconcile"],
  },
  "forge.issue_drafts": { key: "op", what: "forge issue drafts", excluded: ["save", "delete"] },
  "forge.proxy": {
    key: "op",
    what: "forge proxy grants",
    excluded: ["grant", "revoke", "grants", "set_route"],
  },
  "tasks.schedules": {
    key: "action",
    what: "Tasks schedule changes",
    excluded: ["save", "delete", "pause", "resume", "run_now"],
  },
};

export interface CommandShape {
  readonly command: string;
  readonly request?: { readonly op?: unknown; readonly action?: unknown } | null;
}

/**
 * Why `command` is outside the mobile boundary, or null when it is inside.
 * A command with excluded operations whose operation isn't known is outside:
 * the boundary can't vouch for it.
 */
export function excludedReason(command: CommandShape): string | null {
  const excluded = EXCLUDED_COMMANDS[command.command];
  if (excluded) return `${command.command} is ${excluded}`;
  const operations = EXCLUDED_OPERATIONS[command.command];
  if (!operations) return null;
  const operation = command.request?.[operations.key];
  if (typeof operation !== "string") {
    return `${command.command} without a known ${operations.key} may be ${operations.what}`;
  }
  const listed = operations.excluded.includes(operation);
  const wildcard =
    operations.excluded.includes("*") && !(operations.allowed ?? []).includes(operation);
  return listed || wildcard ? `${command.command} ${operation} is ${operations.what}` : null;
}
