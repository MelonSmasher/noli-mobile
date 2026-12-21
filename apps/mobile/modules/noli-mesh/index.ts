import { useSyncExternalStore } from "react";

import meshCoreLock from "./mesh-core.lock.json";
import { createMachines } from "./src/machines";
import { NativeMesh } from "./src/native";
import { createRuntimeClient } from "./src/runtime";
import type { StatusSnapshot } from "./src/status";

export { MESH_ERROR_CODES, MeshError, toMeshError, type MeshErrorCode } from "./src/errors";
export {
  DESCRIPTOR_PATH,
  SESSION_PATH,
  UPDATE_PATH,
  listenerUrls,
  type ExchangeRequest,
  type ExchangeResponse,
  type LifecycleEvent,
  type MachineEvent,
  type MeshListener,
  type MeshMachines,
} from "./src/machines";
export { isInstanceId, type RuntimeClient } from "./src/runtime";
export {
  MESH_STATES,
  PAIRING_STATES,
  STATE_RESETS,
  compareU64,
  type MeshPeer,
  type MeshState,
  type NodeStatus,
  type PairedServer,
  type Pairing,
  type PairingState,
  type StateReset,
  type StatusSnapshot,
} from "./src/status";
export type {
  ListenerMode,
  NativeDiagnostics,
  NativeStartInfo,
  NetworkAvailability,
} from "./src/types";

/** The Mesh Core release linked into this build (mesh-core.lock.json). */
export const MESH_CORE = {
  version: meshCoreLock.version,
  sourceCommit: meshCoreLock.source_commit,
  mobileCAbi: meshCoreLock.mobile_c_abi,
} as const;

/** This JavaScript runtime's view of the process's Mesh Core node: on and off, pairing, status. */
export const NoliMesh = createRuntimeClient(NativeMesh);

/** The loopback route to each paired machine: listeners, exchanges, lifecycle events. */
export const NoliMeshMachines = createMachines(NativeMesh);

/** Device network changes the native runtime reported to the node. */
export const NoliMeshNetwork = {
  subscribe(listener: () => void): () => void {
    const subscription = NativeMesh.addListener("networkChanged", listener);
    return () => subscription.remove();
  },
};

/** The newest Mesh status snapshot, following the native status stream while mounted. */
export function useMeshStatus(): StatusSnapshot | null {
  return useSyncExternalStore(
    (onChange) => NoliMesh.subscribe(onChange),
    () => NoliMesh.latest(),
  );
}
