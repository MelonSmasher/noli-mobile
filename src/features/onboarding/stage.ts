import type {
  MeshError,
  NetworkAvailability,
  StateReset,
  StatusSnapshot,
} from "../../../modules/noli-runtime";
import type { ConnectionStatus } from "../../ui/ConnectionStatusPill";

/**
 * Where this phone's own mesh node is, one stage at a time:
 * every stage is shown separately, and nothing is inferred beyond what the
 * runtime reported.
 */
export type NodeStage =
  /** The node is opening, or Mesh Core is bringing it up. */
  | { readonly kind: "starting" }
  /** `start` failed: keys locked or unavailable, unreadable state, a wrong library. */
  | { readonly kind: "startFailed"; readonly error: MeshError }
  /** The phone has no network, so sign-in and the tailnet are out of reach. */
  | { readonly kind: "networkUnavailable" }
  /** The mesh is off: never joined, or turned off. */
  | { readonly kind: "off" }
  /** Browser sign-in; `authUrl` is null until Tailscale hands one over. */
  | { readonly kind: "signIn"; readonly authUrl: string | null }
  /** Signed in; the tailnet requires an admin to approve this device. */
  | { readonly kind: "approval" }
  /** The tailnet requires network flow logs, which Noli Mesh refuses. */
  | { readonly kind: "policy"; readonly detail: string | null }
  | { readonly kind: "failed"; readonly detail: string | null }
  /** Stopped while the app was in the background; resumes on return. */
  | { readonly kind: "suspended" }
  /** On the tailnet. `warning` is Mesh Core's nonfatal note (the IPv4 one). */
  | { readonly kind: "online"; readonly warning: string | null };

export interface StageInputs {
  readonly snapshot: StatusSnapshot | null;
  /** Why `start` failed, if it did. */
  readonly startError: MeshError | null;
  readonly network: NetworkAvailability;
}

export function nodeStage({ snapshot, startError, network }: StageInputs): NodeStage {
  // A failed start stands until a start succeeds: the node can be open and
  // reporting status while start failed (the Rust client couldn't start), and
  // nothing works for this app until it does.
  if (startError) return { kind: "startFailed", error: startError };
  if (snapshot === null) return { kind: "starting" };
  const status = snapshot.status;
  // A known-missing network explains every not-yet-online stage; the stage
  // that was reached shows again once the network returns.
  if (network === "unavailable" && status.enabled && status.state !== "online") {
    return { kind: "networkUnavailable" };
  }
  switch (status.state) {
    case "disabled":
      return { kind: "off" };
    case "starting":
      return { kind: "starting" };
    case "needs_login":
      return { kind: "signIn", authUrl: status.auth_url ?? null };
    case "needs_approval":
      return { kind: "approval" };
    case "policy_requires_logs":
      return { kind: "policy", detail: status.error ?? null };
    case "error":
      return { kind: "failed", detail: status.error ?? null };
    case "suspended":
      return { kind: "suspended" };
    case "online":
      return { kind: "online", warning: status.error ?? null };
  }
}

/** The status pill for this phone's node. */
export const NODE_PILL: Readonly<Record<NodeStage["kind"], ConnectionStatus>> = {
  starting: { kind: "connecting" },
  startFailed: { kind: "connectionFailed" },
  networkUnavailable: { kind: "offline", lastUpdatedAt: null },
  off: { kind: "offline", lastUpdatedAt: null },
  signIn: { kind: "needsSignIn" },
  approval: { kind: "awaitingApproval" },
  policy: { kind: "connectionFailed" },
  failed: { kind: "connectionFailed" },
  suspended: { kind: "sleeping" },
  online: { kind: "connected" },
};

/** Why Mesh Core replaced this phone's identity, in words, until acknowledged. */
export const STATE_RESET_COPY: Readonly<Record<StateReset, string>> = {
  protected_key_without_state:
    "Noli Mesh's saved state on this phone was missing, so it started fresh with a new identity.",
  protected_key_missing:
    "This phone's protection key was gone (for example after restoring a backup or reinstalling), so Noli Mesh started fresh with a new identity.",
  unprotected_state_discarded:
    "Noli Mesh found state saved without protection and discarded it, so it started fresh with a new identity.",
};

/** What every state reset means for the user, after its reason. */
export const STATE_RESET_CONSEQUENCE =
  "Sign in and pair your machines again. Each machine keeps this phone's old grant until you revoke it there.";
