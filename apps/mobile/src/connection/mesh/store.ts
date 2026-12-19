import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as MobileSecureStorage from "../../persistence/mobile-secure-storage";
import {
  EMPTY_MESH_MACHINES,
  type MeshMachineStore,
  MeshMachineStoreError,
  MeshMachinesDocument,
} from "./machines-document";

export const MESH_MACHINES_KEY = "noli.mesh-machines.v1";
/** Where a record this build cannot read is kept, so a later build can still recover it. */
export const UNREADABLE_MESH_MACHINES_KEY = "noli.mesh-machines.v1.unreadable";

const DocumentJson = Schema.fromJsonString(MeshMachinesDocument);
const decodeDocument = Schema.decodeEffect(DocumentJson);
const encodeDocument = Schema.encodeEffect(DocumentJson);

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
            // A record this build cannot read is set aside, not deleted: the paired machines come
            // back from status, and the switches and retired bindings stay recoverable.
            Effect.catch((error) =>
              Effect.logWarning("Setting aside an unreadable list of Mesh machines", error).pipe(
                Effect.andThen(
                  storage
                    .setItem(UNREADABLE_MESH_MACHINES_KEY, raw)
                    .pipe(Effect.mapError(fail("save"))),
                ),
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
  // Uninterruptible: the native write goes on even if the caller is interrupted, so the cache
  // must take its result too, before the lock lets the next update in.
  const update: MeshMachineStore["update"] = (transform) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const next = transform(yield* loadUnlocked());
        const encoded = yield* encodeDocument(next).pipe(Effect.mapError(fail("encode")));
        yield* storage.setItem(MESH_MACHINES_KEY, encoded).pipe(Effect.mapError(fail("save")));
        yield* Ref.set(state, Option.some(next));
        return next;
      }).pipe(Effect.uninterruptible),
    );

  return { read, update } satisfies MeshMachineStore;
});
