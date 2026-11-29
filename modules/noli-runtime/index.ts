import { useSyncExternalStore } from "react";

import clientMobileLock from "./client-mobile.lock.json";
import meshCoreLock from "./mesh-core.lock.json";
import { createFacadeClient, type MachinesSnapshot } from "./src/client";
import { NativeRuntime } from "./src/native";
import { createRuntimeClient } from "./src/runtime";
import type { StatusSnapshot } from "./src/status";

export {
  ClientError,
  parseOperation,
  type AdmittedOperation,
  type ClientCall,
  type FacadeClient,
  type InboxThread,
  type MachineConnection,
  type MachinesSnapshot,
  type MachineSummary,
  type OpenStreamOptions,
  type OperationStatus,
  type ServerSummary,
  type StreamCheckpoint,
  type StreamEnvelope,
  type StreamHandle,
  type StreamRouter,
  type Uncertainty,
} from "./src/client";
export { decodeMobile, type DialectPart } from "./src/dialect";
export { MeshError, type MeshErrorCode } from "./src/errors";
export type { NativeDiagnostics, NativeRuntimeInfo, NetworkAvailability } from "./src/native";
export type { RuntimeClient } from "./src/runtime";
export {
  MESH_STATES,
  type MeshState,
  type NodeStatus,
  type StateReset,
  type StatusSnapshot,
} from "./src/status";

/** The Mesh Core release linked into this build (modules/noli-runtime/mesh-core.lock.json). */
export const MESH_CORE = {
  version: meshCoreLock.version,
  sourceCommit: meshCoreLock.source_commit,
  mobileCAbi: meshCoreLock.mobile_c_abi,
} as const;

/** The Rust client facade release linked into this build (client-mobile.lock.json). */
export const CLIENT_MOBILE = {
  version: clientMobileLock.version,
  sourceCommit: clientMobileLock.source_commit,
  mobileCAbi: clientMobileLock.mobile_c_abi,
} as const;

/** Noli servers through the Rust client facade, and Mesh Core pairing. */
export const NoliClient = createFacadeClient(NativeRuntime);

/** This JavaScript runtime's view of the process-wide Noli runtime. */
export const NoliRuntime = createRuntimeClient(NativeRuntime);

/** Device network changes the native runtime reported to the node. */
export const NoliNetwork = {
  subscribe(listener: () => void): () => void {
    const subscription = NativeRuntime.addListener("networkChanged", listener);
    return () => subscription.remove();
  },
};

/** The newest machine snapshot from the Rust client facade, followed while mounted. */
export function useMachines(): MachinesSnapshot | null {
  return useSyncExternalStore(
    (onChange) => NoliClient.subscribeMachines(onChange),
    () => NoliClient.latestMachines(),
  );
}

/** The newest mesh status snapshot, following the native status stream while mounted. */
export function useMeshStatus(): StatusSnapshot | null {
  return useSyncExternalStore(
    (onChange) => NoliRuntime.subscribe(onChange),
    () => NoliRuntime.latest(),
  );
}
