import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  deleteItemAsync: vi.fn(),
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

import { BearerConnectionCredential, CredentialStore } from "@noli/client-runtime/connection";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
} from "@noli/client-runtime/platform";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CONNECTION_CATALOG_KEY, make } from "./catalog-store";
import * as ConnectionStorage from "./storage";
import * as MobileSecureStorage from "../persistence/mobile-secure-storage";

const encodeCatalog = Schema.encodeEffect(Schema.fromJsonString(ConnectionCatalogDocument));

function makeStorage(initial: Readonly<Record<string, string>>) {
  const values = new Map(Object.entries(initial));
  const deleted: Array<string> = [];
  const storage = MobileSecureStorage.MobileSecureStorage.of({
    getItem: (key) => Effect.sync(() => values.get(key) ?? null),
    setItem: (key, value) =>
      Effect.sync(() => {
        values.set(key, value);
      }),
    removeItem: (key) =>
      Effect.sync(() => {
        deleted.push(key);
        values.delete(key);
      }),
  });
  return { deleted, storage, values };
}

describe("mobile connection catalog storage", () => {
  it.effect("discards a corrupt catalog and starts empty", () =>
    Effect.gen(function* () {
      const memory = makeStorage({ [CONNECTION_CATALOG_KEY]: "{not-json" });
      const catalog = yield* make().pipe(
        Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
      );

      expect((yield* catalog.read).targets).toHaveLength(0);
      expect(memory.deleted).toEqual([CONNECTION_CATALOG_KEY]);

      yield* catalog.update((document) => document);
      expect(memory.values.has(CONNECTION_CATALOG_KEY)).toBe(true);
    }),
  );

  it.effect("starts empty without a saved catalog", () =>
    Effect.gen(function* () {
      const memory = makeStorage({});
      const catalog = yield* make().pipe(
        Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
      );

      expect((yield* catalog.read).targets).toHaveLength(0);
      expect(memory.deleted).toEqual([]);
    }),
  );

  it.effect("keeps a bearer in memory only, so a new launch cannot read it", () =>
    Effect.gen(function* () {
      const memory = makeStorage({});
      const launch = Effect.service(CredentialStore.ConnectionCredentialStore).pipe(
        Effect.provide(ConnectionStorage.layer),
        Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
      );
      const bearer = new BearerConnectionCredential({ token: "mesh-grant" });

      const first = yield* launch;
      yield* first.put("mesh:instance-1", bearer);
      expect(yield* first.get("mesh:instance-1")).toEqual(Option.some(bearer));
      expect([...memory.values.values()].some((value) => value.includes("mesh-grant"))).toBe(false);

      const second = yield* launch;
      expect(yield* second.get("mesh:instance-1")).toEqual(Option.none());
    }),
  );

  it.effect("never stores a bearer in the catalog, and drops one an earlier build stored", () =>
    Effect.gen(function* () {
      const bearer = new BearerConnectionCredential({ token: "stored-grant" });
      const withBearer = {
        ...EMPTY_CONNECTION_CATALOG_DOCUMENT,
        credentials: [{ connectionId: "mesh:instance-1", credential: bearer }],
      };
      const memory = makeStorage({
        [CONNECTION_CATALOG_KEY]: yield* encodeCatalog(withBearer),
      });
      const catalog = yield* make().pipe(
        Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
      );

      expect((yield* catalog.read).credentials).toEqual([]);
      expect(memory.values.get(CONNECTION_CATALOG_KEY)).not.toContain("stored-grant");

      yield* catalog.update(() => withBearer);
      expect((yield* catalog.read).credentials).toEqual([]);
      expect(memory.values.get(CONNECTION_CATALOG_KEY)).not.toContain("stored-grant");
    }),
  );
});
