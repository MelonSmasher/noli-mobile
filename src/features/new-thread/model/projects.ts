import type { ForgeConnection, ForgeKind, Project } from "@melonsmasher/noli-contracts";

import { FORGE_LABEL } from "./create";

/**
 * New thread's project search (T3 NewTaskRouteScreen: "a different project
 * name or workspace path"): every word of the query, ignoring case, in the
 * project's name or folder path.
 */
export function matchesProjectSearch(
  project: Pick<Project, "name" | "path">,
  query: string,
): boolean {
  const haystack = `${project.name}\n${project.path}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

/** A project row's clone state: usable, cloning, or failed (`Project.clone`). */
export type CloneStatus =
  | { readonly kind: "ready" }
  | { readonly kind: "cloning"; readonly text: string }
  | { readonly kind: "failed"; readonly error: string };

export function cloneStatus(project: Pick<Project, "clone">): CloneStatus {
  const clone = project.clone;
  if (!clone) return { kind: "ready" };
  if (clone.state === "failed") return { kind: "failed", error: clone.error };
  const percent =
    typeof clone.percent === "number" && Number.isFinite(clone.percent)
      ? ` ${Math.min(100, Math.max(0, Math.round(clone.percent)))}%`
      : "";
  const detail = clone.detail?.trim();
  return { kind: "cloning", text: `Cloning…${percent}${detail ? ` · ${detail}` : ""}` };
}

/** One forge account a clone can use, from `ServerInfo.forges`. */
export interface ForgeAccountChoice {
  readonly key: string;
  readonly provider: ForgeKind;
  readonly origin: string;
  readonly account: string;
  readonly login: string;
  readonly label: string;
  readonly webBase: string;
  /** Why the account can't clone now; null when it can. */
  readonly problem: string | null;
}

export function forgeAccountChoices(
  forges: readonly ForgeConnection[] | null | undefined,
): readonly ForgeAccountChoice[] {
  return (forges ?? []).flatMap((connection) =>
    connection.accounts.map((account) => ({
      key: `${connection.origin.id}\u0000${account.id}`,
      provider: connection.origin.provider,
      origin: connection.origin.id,
      account: account.id,
      login: account.login,
      label: `${FORGE_LABEL[connection.origin.provider]} · ${account.login}`,
      webBase: connection.origin.web_base,
      problem:
        account.state === "ready"
          ? null
          : account.state === "revoked"
            ? "Access revoked: reconnect it on the machine"
            : "Sign in again on the machine",
    })),
  );
}
