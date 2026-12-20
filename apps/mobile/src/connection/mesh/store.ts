import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as MobileSecureStorage from "../../persistence/mobile-secure-storage-service";
import {
  EMPTY_MESH_MACHINES,
  type MeshMachineStore,
  MeshMachineStoreError,
  MeshMachinesDocument,
  readMachinesDocument,
} from "./machines-document";

export const MESH_MACHINES_KEY = "noli.mesh-machines.v1";
/** Where a record this build cannot read whole is kept, as it was, so a later build can recover it. */
export const UNREADABLE_MESH_MACHINES_KEY = "noli.mesh-machines.v1.unreadable";

const encodeDocument = Schema.encodeEffect(Schema.fromJsonString(MeshMachinesDocument));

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
    if (raw === null || raw.trim() === "") {
      yield* Ref.set(state, Option.some(EMPTY_MESH_MACHINES));
      return EMPTY_MESH_MACHINES;
    }
    const { document, whole } = readMachinesDocument(raw);
    if (!whole) {
      // Kept as it was, apart, before anything is saved over it; what still reads is used.
      yield* Effect.logWarning("Part of the stored list of Mesh machines could not be read");
      yield* storage.setItem(UNREADABLE_MESH_MACHINES_KEY, raw).pipe(Effect.mapError(fail("save")));
    }
    yield* Ref.set(state, Option.some(document));
    return document;
  });

  const read = lock.withPermits(1)(loadUnlocked());
  // Uninterruptible: the native write goes on even if the caller is interrupted, so the cache
  // must take its result too, before the lock lets the next update in.
  const update: MeshMachineStore["update"] = (transform) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* loadUnlocked();
        const next = transform(current);
        if (next === current) return current;
        const encoded = yield* encodeDocument(next).pipe(Effect.mapError(fail("encode")));
        yield* storage.setItem(MESH_MACHINES_KEY, encoded).pipe(Effect.mapError(fail("save")));
        yield* Ref.set(state, Option.some(next));
        return next;
      }).pipe(Effect.uninterruptible),
    );

  return { read, update } satisfies MeshMachineStore;
});
