import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as MobileSecureStorage from "../../persistence/mobile-secure-storage-service";
import { MeshMachinesDocument } from "./machines-document";
import { MESH_MACHINES_KEY, make, UNREADABLE_MESH_MACHINES_KEY } from "./store";

const decodeDocument = Schema.decodeSync(MeshMachinesDocument);

const studio = { instanceId: "a", environmentId: "environment-a", label: "Studio", enabled: true };

const storeOver = (initial: Readonly<Record<string, string>>) => {
  const values = new Map(Object.entries(initial));
  const storage = MobileSecureStorage.MobileSecureStorage.of({
    getItem: (key) => Effect.sync(() => values.get(key) ?? null),
    setItem: (key, value) =>
      Effect.sync(() => {
        values.set(key, value);
      }),
    removeItem: (key) =>
      Effect.sync(() => {
        values.delete(key);
      }),
  });
  return {
    values,
    store: make().pipe(Effect.provideService(MobileSecureStorage.MobileSecureStorage, storage)),
  };
};

describe("the stored Mesh machines, as kept", () => {
  it.effect("sets a record it cannot read whole aside, as it was, before saving over it", () =>
    Effect.gen(function* () {
      // A newer build's record: a key this one does not know.
      const raw = JSON.stringify({ machines: [studio], retired: [], pinned: ["a"] });
      const { values, store } = storeOver({ [MESH_MACHINES_KEY]: raw });
      const machines = yield* store;
      expect(yield* machines.read).toEqual({ machines: [studio], retired: [] });
      expect(values.get(UNREADABLE_MESH_MACHINES_KEY)).toBe(raw);
      yield* machines.update((current) => ({ ...current, machines: [] }));
      expect(values.get(UNREADABLE_MESH_MACHINES_KEY)).toBe(raw);
      expect(JSON.parse(values.get(MESH_MACHINES_KEY) ?? "")).toEqual({
        machines: [],
        retired: [],
      });
    }),
  );

  it.effect("reads back whole what it saved, every optional field included", () =>
    Effect.gen(function* () {
      const { values, store } = storeOver({});
      const full = {
        machines: [{ ...studio, enabled: false, forgetting: true as const }],
        retired: [
          { instanceId: "b", environmentId: "environment-b", label: "Old", enabled: false },
        ],
        forgetting: [{ instanceId: "c", environmentId: "environment-c", label: "Gone" }],
        resetting: {
          identity: "phone",
          bindings: [{ instanceId: "a", environmentId: "environment-a" }],
        },
      };
      yield* (yield* store).update(() => decodeDocument(full));
      const again = storeOver({ [MESH_MACHINES_KEY]: values.get(MESH_MACHINES_KEY) ?? "" });
      expect(yield* (yield* again.store).read).toEqual(full);
      expect(again.values.has(UNREADABLE_MESH_MACHINES_KEY)).toBe(false);
    }),
  );

  it.effect("sets nothing aside when the record reads whole", () =>
    Effect.gen(function* () {
      const raw = JSON.stringify({ machines: [studio], retired: [] });
      const { values, store } = storeOver({ [MESH_MACHINES_KEY]: raw });
      expect(yield* (yield* store).read).toEqual({ machines: [studio], retired: [] });
      expect(values.has(UNREADABLE_MESH_MACHINES_KEY)).toBe(false);
    }),
  );
});
