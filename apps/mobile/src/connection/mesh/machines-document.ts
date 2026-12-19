import { EnvironmentId } from "@noli/contracts";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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
  /** The user's switch for it, if they switched it off: absent is on. */
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type RetiredBinding = typeof RetiredBinding.Type;

export const MeshMachinesDocument = Schema.Struct({
  machines: Schema.Array(StoredMachine),
  retired: Schema.Array(RetiredBinding),
});
export type MeshMachinesDocument = typeof MeshMachinesDocument.Type;

export const EMPTY_MESH_MACHINES: MeshMachinesDocument = { machines: [], retired: [] };

const decodeDocument = Schema.decodeUnknownOption(Schema.fromJsonString(MeshMachinesDocument));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeMachine = Schema.decodeUnknownOption(StoredMachine);
const decodeRetired = Schema.decodeUnknownOption(RetiredBinding);

const entries = <A>(value: unknown, key: string, decode: (entry: unknown) => Option.Option<A>) => {
  const list = typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
  return Array.isArray(list) ? list.flatMap((entry) => Option.toArray(decode(entry))) : [];
};

/**
 * Reads a stored record. One this build cannot read whole keeps every machine and retired binding
 * that still reads, each with its switch: a bad entry loses only itself. `whole` is false then, so
 * the record is set aside before anything is saved over it.
 */
export function readMachinesDocument(raw: string): {
  readonly document: MeshMachinesDocument;
  readonly whole: boolean;
} {
  const document = decodeDocument(raw);
  if (Option.isSome(document)) return { document: document.value, whole: true };
  const value = Option.getOrUndefined(decodeJson(raw));
  return {
    document: {
      machines: entries(value, "machines", decodeMachine),
      retired: entries(value, "retired", decodeRetired),
    },
    whole: false,
  };
}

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
