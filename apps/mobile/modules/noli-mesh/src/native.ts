import { requireNativeModule } from "expo";

import type { NoliMeshNativeModule } from "./types";

/**
 * The native module: a view onto one process-wide runtime, so a reload gets a new view of the same
 * node and listeners. Every call is asynchronous and runs off the UI and JavaScript threads. Nothing
 * here carries key, identity or descriptor material; a session grant's bearer token is the machine's
 * answer, which the follower keeps in memory only (`.noli-port/PORT-PLAN.md` §5.2).
 */
export const NativeMesh = requireNativeModule<NoliMeshNativeModule>("NoliMesh");
