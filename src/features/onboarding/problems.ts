import { ClientError, MeshError, type MeshErrorCode } from "../../../modules/noli-runtime";

/** What the user was doing when a command failed. */
export type MeshAction =
  | "start"
  | "join"
  | "signIn"
  | "newLink"
  | "turnOff"
  | "retry"
  | "discover"
  | "pair"
  | "confirm"
  | "cancel"
  | "forget"
  | "reset"
  | "acknowledge"
  | "discard";

/** A failed command as the user reads it: what failed, why, and the code verbatim. */
export interface Problem {
  readonly title: string;
  readonly detail: string;
  /** `code: message` exactly as the runtime reported it. */
  readonly raw: string;
  readonly code: MeshErrorCode | "unknown";
}

const TITLES: Record<MeshAction, string> = {
  start: "Noli Mesh didn't start",
  join: "Couldn't join Noli Mesh",
  signIn: "Couldn't open sign-in",
  newLink: "Couldn't get a new sign-in link",
  turnOff: "Couldn't turn off Noli Mesh",
  retry: "Couldn't restart Noli Mesh",
  discover: "Couldn't look for machines",
  pair: "Couldn't start pairing",
  confirm: "Couldn't confirm the server",
  cancel: "Couldn't cancel pairing",
  forget: "Couldn't forget the machine",
  reset: "Couldn't reset Noli Mesh",
  acknowledge: "Couldn't dismiss the notice",
  discard: "Couldn't discard the saved state",
};

/** Why, per code; `state` and `unavailable` depend on the action. */
function hint(code: MeshErrorCode | "unknown", action: MeshAction): string {
  switch (code) {
    case "key_locked":
      return action === "reset"
        ? "The phone's keychain is locked, so nothing was changed. Unlock the phone and reset again."
        : "The phone's keychain is locked. Unlock the phone and try again.";
    case "key_unavailable":
      return "The phone's secure key storage didn't answer. Try again; if it keeps failing, restart the phone.";
    case "state_unreadable":
      return "Noli Mesh's saved state on this phone can't be read. Discarding it starts again with a new identity.";
    case "reset_incomplete":
      return "The reset is done, but the old key couldn't be deleted yet. Unlock the phone and reset again, or the next launch finishes it.";
    case "abi_mismatch":
      return "This build's Noli Mesh library doesn't match the app. Install a matching build.";
    case "storage":
      return "Noli Mesh couldn't write to this phone's storage. Free some space and try again.";
    case "busy":
      return action === "discard"
        ? "Noli Mesh has the state open, so it can't be discarded."
        : "Noli Mesh is busy with another step. Try again in a moment.";
    case "state":
      switch (action) {
        case "confirm":
          return "The machine hasn't approved this pairing. Approve it on the machine first, then confirm here.";
        case "newLink":
        case "signIn":
          return "Sign-in isn't needed right now.";
        case "join":
          return "Noli Mesh is waiting for the phone's network. Try again once it's connected.";
        case "pair":
          return "This machine can't be paired right now. Look for machines again.";
        default:
          return "Noli Mesh can't do that right now.";
      }
    case "not_paired":
      return "This phone isn't paired with that machine.";
    case "denied":
      return "That machine no longer accepts this phone. Pair with it again.";
    case "unavailable":
      return action === "pair"
        ? "The machine didn't answer. Noli has to be running on it, and the tailnet must allow this phone to reach it on TCP 7443."
        : "Noli Mesh couldn't reach the tailnet in time.";
    case "not_started":
      return "Noli Mesh hasn't started on this phone yet.";
    case "cancelled":
      return "The app reloaded before the request finished.";
    case "handle":
      return "Noli Mesh closed. Restart the app.";
    case "too_many_waiters":
      return "Too many requests are waiting. Try again in a moment.";
    case "unsupported":
      return "This build doesn't support that.";
    case "invalid_argument":
      return "Noli Mesh refused the request as malformed.";
    case "client_error":
      return "The Noli client refused the request.";
    case "internal":
    case "unknown":
      return "Something went wrong inside Noli Mesh.";
  }
}

/** Turns a rejection into what the user sees; the runtime's own code and message stay visible. */
export function describeProblem(action: MeshAction, error: unknown): Problem {
  const code: MeshErrorCode | "unknown" = error instanceof MeshError ? error.code : "unknown";
  const raw =
    error instanceof ClientError
      ? `${error.error.code}: ${error.error.message}`
      : error instanceof MeshError
        ? `${error.code}: ${error.message}`
        : String(error);
  return { title: TITLES[action], detail: hint(code, action), raw, code };
}
