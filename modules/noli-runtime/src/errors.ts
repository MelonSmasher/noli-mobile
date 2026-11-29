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
  // The paired server refused this phone (revoked there); only noli_mesh_dial returns it.
  "denied",
  // The linked library speaks another mobile_c_abi.
  "abi_mismatch",
  // A command before start() opened the node.
  "not_started",
  // Too many concurrent nextStatus calls (the bound on pending waiters).
  "too_many_waiters",
  // The JavaScript runtime that asked went away (reload).
  "cancelled",
  // The Rust client facade refused; the message is its UiError JSON.
  "client_error",
] as const;
export type MeshErrorCode = (typeof MESH_ERROR_CODES)[number];

export class MeshError extends Error {
  constructor(
    readonly code: MeshErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "MeshError";
  }
}

/** Converts a native rejection into a MeshError; anything unrecognised is `internal`. */
export function toMeshError(error: unknown): MeshError {
  if (error instanceof MeshError) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error);
  const known = (MESH_ERROR_CODES as readonly string[]).includes(code);
  return new MeshError(known ? (code as MeshErrorCode) : "internal", message);
}
