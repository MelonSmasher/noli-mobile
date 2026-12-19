import { requireNativeModule } from "expo";

import type { NoliMeshNativeModule } from "./types";

/**
 * The native module both platforms implement. It is a view onto one
 * process-wide runtime: a JavaScript reload creates a new module instance
 * against the same node and the same listeners.
 *
 * Every function is asynchronous and runs its Mesh Core call on a native
 * worker or a machine's own thread, never on the UI or JavaScript thread.
 * Nothing here carries key, identity or descriptor material. An exchange
 * answer is what the machine sent: a session grant carries its bearer token,
 * which the follower keeps in memory only (`.noli-port/PORT-PLAN.md` §5.2).
 */
export const NativeMesh = requireNativeModule<NoliMeshNativeModule>("NoliMesh");
