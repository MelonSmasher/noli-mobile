import { EnvironmentId } from "@noli/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as MobileSecureStorage from "../../persistence/mobile-secure-storage";

export const MESH_MACHINES_KEY = "noli.mesh-machines.v1";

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

const DocumentJson = Schema.fromJsonString(MeshMachinesDocument);
const decodeDocument = Schema.decodeEffect(DocumentJson);
const encodeDocument = Schema.encodeEffect(DocumentJson);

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

export const make = Effect.fn("mobile.mesh.makeMachineStore")(function* () {
  const storage = yield* MobileSecureStorage.MobileSecureStorage;
  const fail = (operation: string) => (cause: unknown) =>
    new MeshMachineStoreError({ operation, cause });
  const state = yield* Ref.make<Option.Option<MeshMachinesDocument>>(Option.none());
  const lock = yield* Semaphore.make(1);

  const loadUnlocked = Effect.fn("mobile.mesh.loadMachines")(function* () {
    const cached = yield* Ref.get(state);
    if (Option.isSome(cached)) return cached.value;
    const raw = yield* storage.getItem(MESH_MACHINES_KEY).pipe(Effect.mapError(fail("load")));
    const document =
      raw === null || raw.trim() === ""
        ? EMPTY_MESH_MACHINES
        : yield* decodeDocument(raw).pipe(
            // A record this build cannot read is dropped: the machines are paired again from status.
            Effect.catch((error) =>
              Effect.logWarning("Discarding an unreadable list of Mesh machines", error).pipe(
                Effect.andThen(
                  storage.removeItem(MESH_MACHINES_KEY).pipe(Effect.mapError(fail("delete"))),
                ),
                Effect.as(EMPTY_MESH_MACHINES),
              ),
            ),
          );
    yield* Ref.set(state, Option.some(document));
    return document;
  });

  const read = lock.withPermits(1)(loadUnlocked());
  const update: MeshMachineStore["update"] = (transform) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const next = transform(yield* loadUnlocked());
        const encoded = yield* encodeDocument(next).pipe(Effect.mapError(fail("encode")));
        yield* storage.setItem(MESH_MACHINES_KEY, encoded).pipe(Effect.mapError(fail("save")));
        yield* Ref.set(state, Option.some(next));
        return next;
      }),
    );

  return { read, update } satisfies MeshMachineStore;
});
