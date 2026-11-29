import { CAPABILITIES, familyAvailability } from "@melonsmasher/noli-contracts";
import type {
  ForgeCacheContext,
  ForgeConnection,
  ForgeReadOwner,
  ForgeRepositoryRef,
  Project,
  RepositoryIdentity,
} from "@melonsmasher/noli-contracts";

import { sameValue } from "./equal";

/** Families Tasks needs; none is in the baseline. */
export const TASKS_FAMILIES = [
  "tasks",
  "forge.reads",
  "forge.approvals",
  "forge.accounts",
] as const;

/**
 * Whether a server granted everything Tasks uses. Servers without it hide
 * Tasks; the phone never tries a call to find out.
 */
export function tasksAvailable(granted: readonly string[]): boolean {
  return TASKS_FAMILIES.every(
    (family) => familyAvailability(CAPABILITIES, granted, family).kind === "available",
  );
}

/** Why Tasks can't run on a server that is connected: the server, or this app, needs an update. */
export function tasksUnavailableReason(granted: readonly string[]): string {
  for (const family of TASKS_FAMILIES) {
    const availability = familyAvailability(CAPABILITIES, granted, family);
    if (availability.kind === "update_server") return "Update Noli on this machine to use Tasks.";
    if (availability.kind === "unknown") return "Update this app to use Tasks.";
  }
  return "";
}

/** A project's forge repository, or why it has none the phone can use. */
export type ProjectRepository =
  | { readonly state: "none"; readonly reason: string }
  | {
      readonly state: "ready";
      readonly identity: RepositoryIdentity;
      readonly repository: ForgeRepositoryRef;
    };

export function projectRepository(project: Project): ProjectRepository {
  const identity = project.repository;
  if (!project.is_git || !identity) {
    return { state: "none", reason: "This project isn't a Git repository with a remote." };
  }
  if (!identity.forge) {
    return { state: "none", reason: `${identity.host} isn't a GitHub or GitLab host Noli knows.` };
  }
  if (!identity.origin || !identity.stable) {
    return {
      state: "none",
      reason: "Connect this repository to its forge account in Noli on desktop.",
    };
  }
  return { state: "ready", identity, repository: { origin: identity.origin, id: identity.stable } };
}

/** Why a `forge.cache_context` answer can't be used, by who decides it. */
export type AccountProblem =
  /** The answer is for another repository than the one asked about. */
  | { readonly kind: "mismatch"; readonly reason: string }
  /** The server's accounts say none is bound, signed in or valid for it. */
  | { readonly kind: "account"; readonly reason: string }
  /** The account changed between the answer and the server's published state. */
  | { readonly kind: "changed"; readonly reason: string };

/**
 * Checks a `forge.cache_context` answer against the repository asked about
 * and the server's published accounts: the bound account must be ready, of
 * this origin, at the same authorization generation. Returns why not, or null.
 */
export function accountProblem(
  context: ForgeCacheContext,
  repository: ForgeRepositoryRef,
  forges: readonly ForgeConnection[],
): AccountProblem | null {
  if (!sameValue(context.repository, repository)) {
    return { kind: "mismatch", reason: "The machine answered for another repository." };
  }
  const connection = forges.find((forge) => forge.origin.id === repository.origin);
  const account = connection?.accounts.find((entry) => entry.id === context.account);
  if (!account) {
    return {
      kind: "account",
      reason: "Choose this repository's forge account in Noli on desktop.",
    };
  }
  if (account.state === "needs_sign_in")
    return { kind: "account", reason: `Sign ${account.login} in again in Noli on desktop.` };
  if (account.state === "revoked") {
    return {
      kind: "account",
      reason: `${account.login} was revoked. Connect an account on desktop.`,
    };
  }
  if (account.authorization_generation !== context.authorization_generation) {
    return { kind: "changed", reason: "The forge account changed since the machine answered." };
  }
  return null;
}

/** The owner every project-level forge read uses. */
export function repositoryOwner(context: ForgeCacheContext): ForgeReadOwner {
  return { type: "repository", repository: context.repository, account: context.account };
}

/** Machine-readable codes for a repository with no bound account. */
export const ACTOR_MISSING = "forge_actor_missing";
