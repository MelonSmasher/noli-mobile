import { EnvironmentId } from "@noli/contracts";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// The stored machines' shape and the store's contract, apart from its secure storage.

/**
 * A paired machine whose environment id is known: its registration is seeded at launch, so its
 * cached threads show while it is offline. The user's switch is kept here because the registry
 * keeps it only in memory.
 */
export const StoredMachine = Schema.Struct({
  instanceId: Schema.String,
  environmentId: EnvironmentId,
  label: Schema.String,
  enabled: Schema.Boolean,
});
export type StoredMachine = typeof StoredMachine.Type;

/** A machine's earlier environment, kept registered and suspended until the user acknowledges it. */
export const RetiredBinding = Schema.Struct({
  instanceId: Schema.String,
  environmentId: EnvironmentId,
  label: Schema.String,
});
export type RetiredBinding = typeof RetiredBinding.Type;

export const MeshMachinesDocument = Schema.Struct({
  machines: Schema.Array(StoredMachine),
  retired: Schema.Array(RetiredBinding),
});
export type MeshMachinesDocument = typeof MeshMachinesDocument.Type;

export const EMPTY_MESH_MACHINES: MeshMachinesDocument = { machines: [], retired: [] };

export class MeshMachineStoreError extends Schema.TaggedError<MeshMachineStoreError>()(
  "MeshMachineStoreError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export interface MeshMachineStore {
  readonly read: Effect.Effect<MeshMachinesDocument, MeshMachineStoreError>;
  /** Applies `transform` under a lock and saves the result; returns it. */
  readonly update: (
    transform: (document: MeshMachinesDocument) => MeshMachinesDocument,
  ) => Effect.Effect<MeshMachinesDocument, MeshMachineStoreError>;
}
