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
  /**
   * A Forget began: saved before Mesh Core is told, so a kill in between leaves a mark the next
   * launch finishes, and the machine is never followed meanwhile.
   */
  forgetting: Schema.optionalKey(Schema.Literal(true)),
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

/**
 * An identity reset under way: saved before the node resets, with this device's identity then
 * and the bindings the user agreed to delete. Launch finishes it only if the identity changed.
 */
export const ResetIntent = Schema.Struct({
  identity: Schema.String,
  bindings: Schema.Array(
    Schema.Struct({ instanceId: Schema.String, environmentId: EnvironmentId }),
  ),
});
export type ResetIntent = typeof ResetIntent.Type;

export const MeshMachinesDocument = Schema.Struct({
  machines: Schema.Array(StoredMachine),
  retired: Schema.Array(RetiredBinding),
  /**
   * Bindings a Forget dropped whose registry removal has not gone through yet. Kept here so a kill
   * does not leave their cached data, drafts and outbox for a machine paired again to inherit.
   */
  forgetting: Schema.optionalKey(Schema.Array(RetiredBinding)),
  resetting: Schema.optionalKey(ResetIntent),
});
export type MeshMachinesDocument = typeof MeshMachinesDocument.Type;

export const forgettingOf = (document: MeshMachinesDocument): ReadonlyArray<RetiredBinding> =>
  document.forgetting ?? [];

/** The document with `resetting` set, or left out. */
export const withResetting = (
  document: MeshMachinesDocument,
  resetting: ResetIntent | undefined,
): MeshMachinesDocument => {
  const { resetting: _dropped, ...rest } = document;
  return resetting === undefined ? rest : { ...rest, resetting };
};

/** The document with `forgetting` set; an empty list leaves the key out. */
export const withForgetting = (
  document: MeshMachinesDocument,
  forgetting: ReadonlyArray<RetiredBinding>,
): MeshMachinesDocument => {
  const { forgetting: _dropped, ...rest } = document;
  return forgetting.length === 0 ? rest : { ...rest, forgetting };
};

export const EMPTY_MESH_MACHINES: MeshMachinesDocument = { machines: [], retired: [] };

// A key this build does not know (a newer build's) is not read whole: the record is set aside
// before the next save drops it.
const decodeDocument = Schema.decodeUnknownOption(Schema.fromJsonString(MeshMachinesDocument), {
  onExcessProperty: "error",
});
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeMachine = Schema.decodeUnknownOption(StoredMachine);
const decodeRetired = Schema.decodeUnknownOption(RetiredBinding);
const decodeReset = Schema.decodeUnknownOption(ResetIntent);

const entries = <A>(value: unknown, key: string, decode: (entry: unknown) => Option.Option<A>) => {
  const list = typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
  return Array.isArray(list) ? list.flatMap((entry) => Option.toArray(decode(entry))) : [];
};

/**
 * Reads a stored record. One this build cannot read whole keeps every machine, retired binding and
 * removal still to finish that reads, each with its switch: a bad entry loses only itself. `whole` is false then, so
 * the record is set aside before anything is saved over it.
 */
export function readMachinesDocument(raw: string): {
  readonly document: MeshMachinesDocument;
  readonly whole: boolean;
} {
  const decoded = decodeDocument(raw);
  if (Option.isSome(decoded)) {
    const { document, changed } = consistent(decoded.value);
    return { document, whole: !changed };
  }
  const value = Option.getOrUndefined(decodeJson(raw));
  const forgetting = entries(value, "forgetting", decodeRetired);
  const resetting = Option.getOrUndefined(
    decodeReset(
      typeof value === "object" && value !== null ? Reflect.get(value, "resetting") : null,
    ),
  );
  const { document } = consistent(
    withResetting(
      withForgetting(
        {
          machines: entries(value, "machines", decodeMachine),
          retired: entries(value, "retired", decodeRetired),
        },
        forgetting,
      ),
      resetting,
    ),
  );
  return { document, whole: false };
}

/**
 * One binding per machine and one per environment, as the follower writes them. A record that
 * breaks that loses no environment: a machine's second binding is kept retired, and a second
 * claim on an environment goes, its data staying with the first.
 */
function consistent(document: MeshMachinesDocument): {
  readonly document: MeshMachinesDocument;
  readonly changed: boolean;
} {
  const instances = new Set<string>();
  const environments = new Set<string>();
  const machines: StoredMachine[] = [];
  const retired: RetiredBinding[] = [];
  const forgetting: RetiredBinding[] = [];
  let changed = false;
  for (const machine of document.machines) {
    if (environments.has(machine.environmentId)) {
      changed = true;
      continue;
    }
    environments.add(machine.environmentId);
    if (!instances.has(machine.instanceId)) {
      instances.add(machine.instanceId);
      machines.push(machine);
      continue;
    }
    changed = true;
    const { instanceId, environmentId, label, enabled } = machine;
    retired.push({ instanceId, environmentId, label, ...(enabled ? {} : { enabled: false }) });
  }
  for (const [list, kept] of [
    [document.retired, retired],
    [forgettingOf(document), forgetting],
  ] as const) {
    for (const binding of list) {
      if (environments.has(binding.environmentId)) {
        changed = true;
        continue;
      }
      environments.add(binding.environmentId);
      kept.push(binding);
    }
  }
  if (!changed) return { document, changed };
  return {
    document: withResetting(withForgetting({ machines, retired }, forgetting), document.resetting),
    changed,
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
