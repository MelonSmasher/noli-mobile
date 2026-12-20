import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  meshConnectionId,
  meshUpdateRequiredError,
} from "@noli/client-runtime/connection";
import {
  ExecutionEnvironmentDescriptor,
  MESH_PROTOCOL_RANGE,
  MeshSessionGrant,
  MeshSessionRefusal,
  MeshSessionRequest,
  type MeshUpdateRequired,
  selectMeshProtocolVersion,
} from "@noli/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import type { RetiredBinding, StoredMachine } from "./machines-document";

/** What `exchange()` answered: the parts the follower reads. */
export interface ExchangeAnswer {
  readonly status: number;
  readonly body: string;
}

const encodeSessionRequest = Schema.encodeSync(Schema.fromJsonString(MeshSessionRequest));

/** The body of `POST /api/mesh/session`, as the desktop sends it, from a phone. */
export const sessionRequestBody = (clientVersion: string): string =>
  encodeSessionRequest({
    protocol: MESH_PROTOCOL_RANGE,
    clientVersion,
    clientKind: "mobile",
  });

/**
 * How a machine answered a session request (section 5.2 of .noli-port/PORT-PLAN.md). A grant counts
 * only with a shared version and `forwardedGuard: true`; a 409, no shared version or no guard is a
 * skew. Any other status, a 403 included, is `refused` (no session, not a verdict).
 */
export type SessionAnswer =
  | { readonly _tag: "granted"; readonly token: string }
  | { readonly _tag: "skew"; readonly code: MeshUpdateRequired; readonly serverVersion: string }
  | { readonly _tag: "refused" }
  | { readonly _tag: "malformed" };

const decodeGrant = Schema.decodeUnknownOption(Schema.fromJsonString(MeshSessionGrant));
const decodeRefusal = Schema.decodeUnknownOption(Schema.fromJsonString(MeshSessionRefusal));
/**
 * What the follower reads of a descriptor, and nothing more: a newer server's descriptor (a new
 * platform, say) still names its environment.
 */
const MachineDescriptor = Schema.Struct({
  environmentId: ExecutionEnvironmentDescriptor.fields.environmentId,
  label: Schema.optionalKey(Schema.String),
});
const decodeDescriptor = Schema.decodeUnknownOption(Schema.fromJsonString(MachineDescriptor));

export function readSessionAnswer(answer: ExchangeAnswer): SessionAnswer {
  if (answer.status === 409) {
    return Option.match(decodeRefusal(answer.body), {
      onNone: () => ({ _tag: "malformed" }),
      onSome: (refusal) => ({
        _tag: "skew",
        code: refusal.code,
        serverVersion: refusal.serverVersion,
      }),
    });
  }
  if (answer.status !== 200) return { _tag: "refused" };
  const grant = decodeGrant(answer.body);
  // An empty token grants nothing: it would also pass for the token a machine had before.
  if (Option.isNone(grant) || grant.value.bearerToken === "") return { _tag: "malformed" };
  const serverVersion = grant.value.serverVersion ?? "";
  // A shared version must be stated: a grant that lists none comes from a server too old to trust.
  const selected =
    grant.value.protocolVersions === undefined
      ? "server_update_required"
      : selectMeshProtocolVersion(grant.value.protocolVersions, MESH_PROTOCOL_RANGE);
  if (typeof selected === "string") return { _tag: "skew", code: selected, serverVersion };
  if (grant.value.forwardedGuard !== true) {
    return { _tag: "skew", code: "server_update_required", serverVersion };
  }
  return { _tag: "granted", token: grant.value.bearerToken };
}

/** The machine's descriptor from `GET /.well-known/noli/environment`, if it answered one. */
export function readDescriptor(
  answer: ExchangeAnswer,
): Option.Option<typeof MachineDescriptor.Type> {
  return answer.status === 200 ? decodeDescriptor(answer.body) : Option.none();
}

/**
 * Why a registered machine is paused for good until something changes: a version skew, a machine
 * that no longer accepts this phone, or a build that has no forwarded dial to reach it with.
 */
export type Verdict =
  | { readonly _tag: "skew"; readonly code: MeshUpdateRequired; readonly serverVersion: string }
  | { readonly _tag: "denied" }
  | { readonly _tag: "noForwardedDial" };

/** The route a machine's registration points at, and what the follower last learned about it. */
export interface MachineRoute {
  /** The machine's listener port, or 0 while it is unbound. */
  readonly port: number;
  /** The bearer from the last grant, or empty before one (as the web registers a refused route). */
  readonly token: string;
  readonly verdict: Verdict | null;
}

// A registration needs loopback URLs even while it never connects: an unbound machine (always
// suspended) and a retired binding point at the discard port.
const PLACEHOLDER_PORT = 9;

const urls = (port: number) => {
  const target = port > 0 ? port : PLACEHOLDER_PORT;
  return { httpBaseUrl: `http://127.0.0.1:${target}`, wsBaseUrl: `ws://127.0.0.1:${target}` };
};

function unsupportedFor(
  verdict: Verdict,
  label: string,
): BearerConnectionRegistration["unsupported"] {
  switch (verdict._tag) {
    case "skew": {
      const error = meshUpdateRequiredError({
        code: verdict.code,
        serverLabel: label,
        serverVersion: verdict.serverVersion,
      });
      return {
        reason: error.message,
        ...(error.versionSkew === undefined ? {} : { versionSkew: error.versionSkew }),
      };
    }
    case "denied":
      return {
        reason: m(msg("This machine no longer accepts this device. Pair it again, or Forget it.")),
      };
    case "noForwardedDial":
      return { reason: m(msg("This build of the app cannot reach paired machines yet.")) };
  }
}

/** A stored machine's platform registration. A new entry starts suspended. */
export function machineRegistration(
  machine: StoredMachine,
  route: MachineRoute,
): BearerConnectionRegistration {
  const connectionId = meshConnectionId(machine.instanceId);
  return new BearerConnectionRegistration({
    target: new BearerConnectionTarget({
      environmentId: machine.environmentId,
      label: machine.label,
      connectionId,
    }),
    profile: new BearerConnectionProfile({
      connectionId,
      environmentId: machine.environmentId,
      label: machine.label,
      ...urls(route.port),
    }),
    // No bearer on the placeholder port: whatever listens there never sees a live token.
    credential: new BearerConnectionCredential({ token: route.port > 0 ? route.token : "" }),
    ...(route.verdict === null
      ? {}
      : { unsupported: unsupportedFor(route.verdict, machine.label) }),
    suspended: true,
  });
}

/**
 * The id of a machine's earlier environment. It fails client-runtime's `mesh:` prefix test on
 * purpose, so it gets no Mesh bearer handling, and removing it touches only its own credential.
 */
export const retiredConnectionId = (binding: RetiredBinding): string =>
  `mesh-retired:${binding.instanceId}:${binding.environmentId}`;

/** A retired binding's registration: suspended, never connecting, kept for its cached data. */
export function retiredRegistration(binding: RetiredBinding): BearerConnectionRegistration {
  const connectionId = retiredConnectionId(binding);
  return new BearerConnectionRegistration({
    target: new BearerConnectionTarget({
      environmentId: binding.environmentId,
      label: binding.label,
      connectionId,
    }),
    profile: new BearerConnectionProfile({
      connectionId,
      environmentId: binding.environmentId,
      label: binding.label,
      ...urls(0),
    }),
    credential: new BearerConnectionCredential({ token: "" }),
    suspended: true,
  });
}
