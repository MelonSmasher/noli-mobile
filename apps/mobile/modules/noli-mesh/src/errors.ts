import * as Schema from "effect/Schema";

/**
 * Error codes the native module rejects with. The first group maps one to
 * one onto Mesh Core's `NOLI_MESH_E_*` codes (`noli_mesh.h`); the rest are
 * the module's own.
 */
export const MESH_ERROR_CODES = [
  "invalid_argument",
  "handle",
  "busy",
  "state",
  "not_paired",
  "unavailable",
  "unsupported",
  "storage",
  "internal",
  "key_locked",
  "key_unavailable",
  "state_unreadable",
  "reset_incomplete",
  // The paired machine refused this phone (revoked there): a dial, an exchange
  // or a forwarded connection. Terminal until it is paired again.
  "denied",
  // The linked library speaks another mobile_c_abi than the header it was built against.
  "abi_mismatch",
  // A command before start() opened the node.
  "not_started",
  // Too many concurrent nextStatus calls (the bound on pending waiters).
  "too_many_waiters",
  // The asking JavaScript runtime went away, the app went to the background, or (an exchange) a newer
  // session, a forget, a reset or another denial overtook it: the result is discarded. In the
  // foreground, ask again; in the background, wait for the foreground.
  "cancelled",
  // exchange(): the method and path are not on the native allowlist.
  "not_allowed",
  // exchange(): the machine's answer is malformed or the stream closed early.
  "protocol",
  // exchange(): the machine's answer is larger than the module accepts.
  "too_large",
  // setForwarding(true): no fresh session grant with `forwardedGuard: true`
  // from this machine since the app came to the foreground.
  "no_guard",
  // setForwarding(true): the app is in the background.
  "background",
  // bindListener(): no loopback port could be bound. setForwarding(true): the
  // listener is unbound (port 0); bind it again first.
  "bind_failed",
] as const;
export type MeshErrorCode = (typeof MESH_ERROR_CODES)[number];

/** A failure from the native module, by its code. */
export class MeshError extends Schema.TaggedError<MeshError>()("MeshError", {
  code: Schema.Literals(MESH_ERROR_CODES),
  message: Schema.String,
}) {}

export const meshError = (code: MeshErrorCode, message: string): MeshError =>
  new MeshError({ code, message });

export const isMeshError = Schema.is(MeshError);

/** Converts a native rejection into a MeshError; anything unrecognised is `internal`. */
export function toMeshError(error: unknown): MeshError {
  if (isMeshError(error)) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error);
  const known = (MESH_ERROR_CODES as readonly string[]).includes(code);
  return meshError(known ? (code as MeshErrorCode) : "internal", message);
}

/** Runs a native call and turns its rejection into a MeshError. */
export async function meshCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toMeshError(error);
  }
}
