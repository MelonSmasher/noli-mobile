/**
 * Mesh Core's node status (`noli_mesh_status` in `noli_mesh.h`), with the
 * states and reset reasons the mobile C ABI documents. The field names are
 * the C ABI's, snake case.
 */
export const MESH_STATES = [
  "disabled",
  "starting",
  "needs_login",
  "needs_approval",
  "online",
  "suspended",
  "error",
  "policy_requires_logs",
] as const;
export type MeshState = (typeof MESH_STATES)[number];

export const STATE_RESETS = [
  "protected_key_without_state",
  "protected_key_missing",
  "unprotected_state_discarded",
] as const;
export type StateReset = (typeof STATE_RESETS)[number];

/** A tailnet peer discovery found (`noli_mesh_discover`). Discovery is not trust. */
export interface MeshPeer {
  readonly peer_id: string;
  /** 64 lowercase hex: the SHA-256 of the machine's application key. */
  readonly instance_id: string;
  readonly name: string;
  readonly online: boolean;
  readonly paired: boolean;
}

/** A machine this phone has paired with (`servers`). */
export interface PairedServer {
  readonly instance_id: string;
  readonly peer_id: string;
  readonly name: string;
}

export const PAIRING_STATES = [
  "pending",
  "approved",
  "complete",
  "rejected",
  "expired",
  "error",
] as const;
export type PairingState = (typeof PAIRING_STATES)[number];

/** An outgoing comparison pairing (`noli_mesh_pair_start`, status `pairings`). */
export interface Pairing {
  /** 64 lowercase hex. */
  readonly request_id: string;
  readonly peer_id: string;
  readonly instance_id: string;
  readonly name: string;
  readonly direction: "outgoing";
  /** The comparison code both devices show. */
  readonly code: string;
  readonly state: PairingState;
  /** When the 120 s window ends, Unix milliseconds. */
  readonly expires_ms: number;
  readonly error: string | null;
}

export interface NodeStatus {
  readonly enabled: boolean;
  readonly state: MeshState;
  /** An https sign-in link on a documented Tailscale host, or null. */
  readonly auth_url: string | null;
  readonly error: string | null;
  /** This phone's own instance id. */
  readonly instance_id: string;
  readonly name: string;
  readonly peers: readonly MeshPeer[];
  readonly servers: readonly PairedServer[];
  /** Always empty on the controller-only node. */
  readonly controllers: readonly never[];
  readonly pairings: readonly Pairing[];
  /** Why a new identity replaced the stored one, until acknowledged. */
  readonly state_reset?: StateReset;
}

/** One status snapshot; `seq` is a u64 kept as a decimal string. */
export interface StatusSnapshot {
  readonly seq: string;
  readonly status: NodeStatus;
}

const U64_MAX = (1n << 64n) - 1n;

/** Accepts a canonical decimal u64 (no sign, no leading zeros) and returns it. */
export function parseU64(text: unknown, what: string): string {
  if (typeof text !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(text) || BigInt(text) > U64_MAX) {
    throw new TypeError(`${what} must be a decimal u64 string, got ${JSON.stringify(text)}.`);
  }
  return text;
}

/** Orders two decimal u64 strings without converting them to IEEE-754 numbers. */
export function compareU64(left: string, right: string): number {
  const a = BigInt(left);
  const b = BigInt(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The Tailscale sign-in hosts the C ABI documents for `auth_url`. */
const AUTH_HOSTS: Readonly<Record<string, true>> = {
  "login.tailscale.com": true,
  "controlplane.tailscale.com": true,
};

function fail(message: string): never {
  throw new TypeError(`Mesh status: ${message}`);
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${what} is not an object`);
  }
  return value as Record<string, unknown>;
}

function text(object: Record<string, unknown>, key: string, what: string): string {
  const value = object[key];
  if (typeof value !== "string") fail(`${what}.${key} is not a string`);
  return value;
}

function optionalText(object: Record<string, unknown>, key: string, what: string) {
  const value = object[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") fail(`${what}.${key} is not a string or null`);
  return value;
}

function flag(object: Record<string, unknown>, key: string, what: string): boolean {
  const value = object[key];
  if (typeof value !== "boolean") fail(`${what}.${key} is not a boolean`);
  return value;
}

function list<T>(
  object: Record<string, unknown>,
  key: string,
  item: (value: unknown, what: string) => T,
): T[] {
  const value = object[key];
  if (!Array.isArray(value)) fail(`${key} is not an array`);
  return value.map((entry, index) => item(entry, `${key}[${index}]`));
}

function oneOf<T extends string>(value: string, allowed: readonly T[], what: string): T {
  if (!(allowed as readonly string[]).includes(value)) fail(`${what} is ${JSON.stringify(value)}`);
  return value as T;
}

/**
 * Only https URLs on the documented Tailscale sign-in hosts are kept; anything
 * else would be opened in the system browser, so it fails the snapshot.
 */
function authUrl(value: string | null): string | null {
  if (value === null) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail("auth_url is not a URL");
  }
  if (url.protocol !== "https:" || AUTH_HOSTS[url.hostname] !== true) {
    fail(`auth_url is not a Tailscale sign-in URL (${url.protocol}//${url.hostname})`);
  }
  return value;
}

function peer(value: unknown, what: string): MeshPeer {
  const object = record(value, what);
  return {
    peer_id: text(object, "peer_id", what),
    instance_id: text(object, "instance_id", what),
    name: text(object, "name", what),
    online: flag(object, "online", what),
    paired: flag(object, "paired", what),
  };
}

function server(value: unknown, what: string): PairedServer {
  const object = record(value, what);
  return {
    instance_id: text(object, "instance_id", what),
    peer_id: text(object, "peer_id", what),
    name: text(object, "name", what),
  };
}

function pairing(value: unknown, what: string): Pairing {
  const object = record(value, what);
  const expires = object.expires_ms;
  if (typeof expires !== "number" || !Number.isSafeInteger(expires)) {
    fail(`${what}.expires_ms is not a safe integer`);
  }
  return {
    request_id: text(object, "request_id", what),
    peer_id: text(object, "peer_id", what),
    instance_id: text(object, "instance_id", what),
    name: text(object, "name", what),
    direction: oneOf(text(object, "direction", what), ["outgoing"] as const, `${what}.direction`),
    code: text(object, "code", what),
    state: oneOf(text(object, "state", what), PAIRING_STATES, `${what}.state`),
    expires_ms: expires,
    error: optionalText(object, "error", what),
  };
}

function controller(_value: unknown, what: string): never {
  // The controller-only core always reports []; an entry means the library
  // is not the controller-only build.
  fail(`${what}: a controller-only node reported an incoming controller`);
}

/** Parses and validates the status JSON the native module delivers. */
export function parseStatus(json: string): NodeStatus {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    fail("not JSON");
  }
  const object = record(parsed, "status");
  const reset = object.state_reset;
  const status: NodeStatus = {
    enabled: flag(object, "enabled", "status"),
    state: oneOf(text(object, "state", "status"), MESH_STATES, "status.state"),
    auth_url: authUrl(optionalText(object, "auth_url", "status")),
    error: optionalText(object, "error", "status"),
    instance_id: text(object, "instance_id", "status"),
    name: text(object, "name", "status"),
    peers: list(object, "peers", peer),
    servers: list(object, "servers", server),
    controllers: list(object, "controllers", controller),
    pairings: list(object, "pairings", pairing),
    ...(reset === undefined || reset === null
      ? {}
      : {
          state_reset: oneOf(
            typeof reset === "string" ? reset : fail("status.state_reset is not a string"),
            STATE_RESETS,
            "status.state_reset",
          ),
        }),
  };
  return status;
}
