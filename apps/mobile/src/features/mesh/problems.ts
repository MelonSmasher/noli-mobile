import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";
import { MESH_PRODUCT } from "./product";

/** What the user was doing when a Mesh command failed. */
export type MeshAction =
  | "start"
  | "discard"
  | "turnOn"
  | "turnOff"
  | "signIn"
  | "newLink"
  | "restart"
  | "discover"
  | "pair"
  | "confirm"
  | "cancel"
  | "retry"
  | "switch"
  | "forget"
  | "handOver"
  | "reset"
  | "acknowledge"
  | "update";

/** A failed command as the user reads it: what failed, why, and the error as it came. */
export interface Problem {
  readonly title: string;
  readonly detail: string;
  readonly raw: string | null;
}

function titleOf(action: MeshAction, resolve: MessageResolver): string {
  switch (action) {
    case "start":
      return resolve(msg`${{ product: MESH_PRODUCT }} didn't start`);
    case "discard":
      return resolve(msg("Couldn't discard the saved state"));
    case "turnOn":
      return resolve(msg`Couldn't turn on ${{ product: MESH_PRODUCT }}`);
    case "turnOff":
      return resolve(msg`Couldn't turn off ${{ product: MESH_PRODUCT }}`);
    case "signIn":
      return resolve(msg("Couldn't open sign-in"));
    case "newLink":
      return resolve(msg("Couldn't get a new sign-in link"));
    case "restart":
      return resolve(msg`Couldn't restart ${{ product: MESH_PRODUCT }}`);
    case "discover":
      return resolve(msg("Couldn't look for machines"));
    case "pair":
      return resolve(msg("Couldn't start pairing"));
    case "confirm":
      return resolve(msg("Couldn't confirm the pairing"));
    case "cancel":
      return resolve(msg("Couldn't cancel the pairing"));
    case "retry":
      return resolve(msg("Couldn't retry the machine"));
    case "switch":
      return resolve(msg("Couldn't switch the machine"));
    case "forget":
      return resolve(msg("Couldn't forget the machine"));
    case "handOver":
      return resolve(msg("Couldn't use the older record's data"));
    case "reset":
      return resolve(msg("Couldn't reset this device's identity"));
    case "acknowledge":
      return resolve(msg("Couldn't finish the new identity"));
    case "update":
      return resolve(msg("Couldn't start the update"));
  }
}

/** The native code (`MeshError`, `MeshNativeCallError`) or a hand-over's reason, if the error has one. */
export function problemCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  if ("_tag" in error && error._tag === "MeshTargetsChangedError") return "targets_changed";
  if ("_tag" in error && error._tag === "PlatformEnvironmentRemovalError") return "removal";
  if ("_tag" in error && error._tag === "MeshMachineStoreError") {
    return "operation" in error && error.operation === "load" ? "store_load" : "store";
  }
  if ("code" in error && typeof error.code === "string") return error.code;
  if ("reason" in error && typeof error.reason === "string") return error.reason;
  return null;
}

function hintFor(code: string | null, action: MeshAction, resolve: MessageResolver): string {
  switch (code) {
    case "key_locked":
      return action === "reset"
        ? resolve(
            msg(
              "The device's keychain is locked, so nothing changed. Unlock the device and try again.",
            ),
          )
        : resolve(msg("The device's keychain is locked. Unlock the device and try again."));
    case "key_unavailable":
      return resolve(
        msg(
          "The device's secure key storage didn't answer. Try again, and restart the device if it keeps failing.",
        ),
      );
    case "storage":
      return resolve(
        msg("Noli Mesh couldn't write to this device's storage. Free some space and try again."),
      );
    case "busy":
      return resolve(msg("Noli Mesh is busy with another step. Try again in a moment."));
    case "state":
      return action === "confirm"
        ? resolve(
            msg(
              "The machine hasn't approved this pairing yet. Approve it there, then confirm here.",
            ),
          )
        : action === "pair"
          ? resolve(msg("This machine can't be paired right now. Look for machines again."))
          : resolve(msg("Noli Mesh can't do that right now."));
    case "unavailable":
      if (action === "handOver") {
        return resolve(
          msg(
            "The older record's machine could not be asked whether it is still there, so nothing was handed over. Try again in a moment.",
          ),
        );
      }
      return action === "pair" || action === "update"
        ? resolve(
            msg(
              "The machine didn't answer. Noli must be running on it, and the tailnet must let this device reach it.",
            ),
          )
        : resolve(msg("Noli Mesh couldn't reach the tailnet in time."));
    case "not_started":
      return resolve(msg("Noli Mesh hasn't started on this device yet."));
    case "not_paired":
      return resolve(msg("This device isn't paired with that machine."));
    case "denied":
      return resolve(msg("That machine no longer accepts this device."));
    case "holder_online":
      return resolve(
        msg(
          "The older record's machine is online, so it is another machine, not this one reset. Nothing was handed over.",
        ),
      );
    case "not_waiting":
      return resolve(msg("This machine no longer waits for the older record's data."));
    case "background":
      return resolve(msg("The app left the foreground, so nothing was done. Try again."));
    case "removal":
      return resolve(
        msg(
          "This device couldn't finish deleting yet. It tries again, at the latest when the app next starts.",
        ),
      );
    case "claimant_unreachable":
      return resolve(
        msg(
          "The machine waiting for the data could not be reached, so nothing was handed over. Try again once it is online.",
        ),
      );
    case "store":
      // A hand-over that could not save may already have unpaired the older machine in Mesh Core;
      // running it again finds it unpaired and finishes.
      return action === "handOver"
        ? resolve(
            msg(
              "This device couldn't save the hand-over. It's safe to try again: the hand-over picks up where it stopped.",
            ),
          )
        : resolve(msg("This device couldn't save its list of machines. Try again."));
    case "store_load":
      return resolve(
        msg("This device couldn't read its list of machines, so nothing changed. Try again."),
      );
    case "update_refused":
      return resolve(
        msg("The machine didn't start the update. Its row now shows what it answered."),
      );
    case "update_forbidden":
      return resolve(
        msg`This device's pairing can't update that machine. Run ${{ command: "noli update" }} there.`,
      );
    case "targets_changed":
      return resolve(
        msg("What this would delete changed since you were asked, so nothing was done. Try again."),
      );
    default:
      return resolve(msg("Something went wrong. Try again."));
  }
}

/** Turns a failure into what the user sees, keeping the error's own words for the record. */
export function describeProblem(
  action: MeshAction,
  error: unknown,
  resolve: MessageResolver = m,
): Problem {
  const code = problemCode(error);
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String(error.message)
      : null;
  const raw = [code, message].filter((part) => part !== null && part !== "").join(": ");
  return {
    title: titleOf(action, resolve),
    detail: hintFor(code, action, resolve),
    raw: raw === "" ? null : raw,
  };
}
