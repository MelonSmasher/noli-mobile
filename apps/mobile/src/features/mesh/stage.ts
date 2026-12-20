import { msg } from "gt-react-native";

import type { NetworkAvailability, NodeStatus, StateReset } from "../../../modules/noli-mesh";
import { m, type MessageResolver } from "../../i18n/messages";
import { MESH_PRODUCT } from "./product";

/** Why the node did not open: the native error code, and its message for the record. */
export interface StartFailure {
  readonly code: string;
  readonly detail: string | null;
}

/**
 * Where this phone's own Mesh node is (section 7 of .noli-port/PORT-PLAN.md). Each stage is shown
 * on its own, and nothing is inferred beyond what Mesh Core reported.
 */
export type NodeStage =
  | { readonly kind: "starting" }
  /** The node did not open: keys locked, unreadable state, a wrong library. */
  | { readonly kind: "startFailed"; readonly failure: StartFailure }
  | { readonly kind: "networkUnavailable" }
  /** Never joined, or turned off. */
  | { readonly kind: "off" }
  /** `authUrl` is null until Tailscale hands one over. */
  | { readonly kind: "signIn"; readonly authUrl: string | null }
  | { readonly kind: "approval" }
  /** The tailnet requires network flow logs, which Noli Mesh refuses to send. */
  | { readonly kind: "policy"; readonly detail: string | null }
  | { readonly kind: "failed"; readonly detail: string | null }
  /** Stopped while the app is in the background. */
  | { readonly kind: "suspended" }
  /** `warning` is Mesh Core's nonfatal note, such as missing IPv4 addresses. */
  | { readonly kind: "online"; readonly warning: string | null };

export interface StageInputs {
  readonly status: NodeStatus | null;
  readonly startFailure: StartFailure | null;
  readonly network: NetworkAvailability;
}

export function nodeStage({ status, startFailure, network }: StageInputs): NodeStage {
  // A failed start stands until a start succeeds, even over a status from before it.
  if (startFailure !== null) return { kind: "startFailed", failure: startFailure };
  if (status === null) return { kind: "starting" };
  // A known missing network explains every stage short of online; the stage shows again after.
  if (network === "unavailable" && status.enabled && status.state !== "online") {
    return { kind: "networkUnavailable" };
  }
  switch (status.state) {
    case "disabled":
      return { kind: "off" };
    case "starting":
      return { kind: "starting" };
    case "needs_login":
      return { kind: "signIn", authUrl: status.auth_url };
    case "needs_approval":
      return { kind: "approval" };
    case "policy_requires_logs":
      return { kind: "policy", detail: status.error };
    case "error":
      return { kind: "failed", detail: status.error };
    case "suspended":
      return { kind: "suspended" };
    case "online":
      return { kind: "online", warning: status.error };
  }
}

export interface StageCopy {
  readonly title: string;
  readonly body: string;
  /** Mesh Core's own words, shown as they came. */
  readonly detail: string | null;
}

function startFailedCopy(failure: StartFailure, resolve: MessageResolver): StageCopy {
  const detail = failure.detail;
  switch (failure.code) {
    case "key_locked":
      return {
        title: resolve(msg("Unlock this device")),
        body: resolve(
          msg(
            "Noli Mesh keeps its keys in this device's keychain, which is locked. Unlock the device and try again.",
          ),
        ),
        detail,
      };
    case "state_unreadable":
      return {
        title: resolve(msg("Saved state can't be read")),
        body: resolve(
          msg(
            "Noli Mesh's saved state on this device can't be read. Discarding it starts again with a new identity, and you pair your machines again.",
          ),
        ),
        detail,
      };
    case "reset_incomplete":
      return {
        title: resolve(msg("Finish the reset")),
        body: resolve(
          msg(
            "The reset is done, but the old key couldn't be deleted yet. Unlock the device and try again.",
          ),
        ),
        detail,
      };
    case "abi_mismatch":
    case "unsupported":
      return {
        title: resolve(msg`This build can't run ${{ product: MESH_PRODUCT }}`),
        body: resolve(
          msg("Its Noli Mesh library doesn't match the app. Install a matching build."),
        ),
        detail,
      };
    default:
      return {
        title: resolve(msg`${{ product: MESH_PRODUCT }} didn't start`),
        body: resolve(msg("Try again. If it keeps failing, restart the app.")),
        detail,
      };
  }
}

/** What each stage says, for this phone as the tailnet names it. */
export function stageCopy(
  stage: NodeStage,
  phoneName: string | null,
  resolve: MessageResolver = m,
): StageCopy {
  const phone = phoneName ?? resolve(msg("this device"));
  switch (stage.kind) {
    case "starting":
      return {
        title: resolve(msg`Starting ${{ product: MESH_PRODUCT }}`),
        body: resolve(
          msg(
            "This device brings up its own Noli Mesh node. No VPN profile or system Tailscale is involved.",
          ),
        ),
        detail: null,
      };
    case "startFailed":
      return startFailedCopy(stage.failure, resolve);
    case "networkUnavailable":
      return {
        title: resolve(msg("No network")),
        body: resolve(
          msg(
            "Connect this device to Wi-Fi or mobile data. Noli Mesh carries on once the network is back.",
          ),
        ),
        detail: null,
      };
    case "off":
      return {
        title: resolve(msg`${{ product: MESH_PRODUCT }} is off`),
        body: resolve(
          msg(
            "Turn it on to reach your machines. This device joins your Tailscale tailnet with its own node, and nothing else on the device goes through it.",
          ),
        ),
        detail: null,
      };
    case "signIn":
      return {
        title: resolve(msg("Sign in to Tailscale")),
        body:
          stage.authUrl === null
            ? resolve(
                msg("Waiting for Tailscale's sign-in link. If it doesn't come, ask for a new one."),
              )
            : resolve(
                msg(
                  "Sign in with your Tailscale account in the browser, then come back. Noli continues by itself.",
                ),
              ),
        detail: null,
      };
    case "approval":
      return {
        title: resolve(msg("Waiting for tailnet approval")),
        body: resolve(
          msg`Your tailnet requires an admin to approve new devices. In the Tailscale admin console, open Machines and approve ${{ phone }}. Noli continues by itself.`,
        ),
        detail: null,
      };
    case "policy":
      return {
        title: resolve(msg("Your tailnet requires flow logs")),
        body: resolve(
          msg(
            "The tailnet's policy turns on network flow logging, which Noli Mesh refuses to send. An admin can exclude this device from flow logs in the Tailscale admin console, then try again.",
          ),
        ),
        detail: stage.detail,
      };
    case "failed":
      return {
        title: resolve(msg`${{ product: MESH_PRODUCT }} stopped`),
        body: resolve(msg("Noli Mesh hit an error on this device. Try again.")),
        detail: stage.detail,
      };
    case "suspended":
      return {
        title: resolve(msg("Paused")),
        body: resolve(
          msg(
            "Noli Mesh pauses while the app is in the background and resumes when you come back.",
          ),
        ),
        detail: null,
      };
    case "online":
      return {
        title: resolve(msg("On your tailnet")),
        body: resolve(
          msg`${{ phone }} is on your tailnet. Being on the tailnet grants nothing by itself: each machine approves this device when you pair.`,
        ),
        detail: stage.warning,
      };
  }
}

/** Why Mesh Core replaced this phone's identity, and what follows, until acknowledged. */
export function stateResetCopy(reason: StateReset, resolve: MessageResolver = m): string {
  const why = {
    protected_key_without_state: resolve(
      msg(
        "Noli Mesh's saved state on this device was missing, so it started fresh with a new identity.",
      ),
    ),
    protected_key_missing: resolve(
      msg(
        "This device's protection key was gone, after restoring a backup or reinstalling, so Noli Mesh started fresh with a new identity.",
      ),
    ),
    unprotected_state_discarded: resolve(
      msg(
        "Noli Mesh found state saved without protection and discarded it, so it started fresh with a new identity.",
      ),
    ),
  }[reason];
  return `${why} ${resolve(
    msg(
      "Your machines no longer know this device: pair them again before you start over, so each keeps what this device holds for it. Each keeps this device's old grant until you revoke it there.",
    ),
  )}`;
}
