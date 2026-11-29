import { Directory, Paths } from "expo-file-system";
import { openDatabaseAsync } from "expo-sqlite";

import { noliVault } from "../../../modules/noli-vault";
import {
  openProtectedStorage,
  ProtectedStorageUnavailable,
  SealedFileStore,
} from "./protected-storage";

jest.mock("../../../modules/noli-vault", () => ({ noliVault: jest.fn() }));
jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn() }));

const prepareCache = jest.fn();
const sealedWrite = jest.fn(async () => undefined);
const sealedRead = jest.fn(async () => new Uint8Array([1, 2, 3]));
const addListener = jest.fn();

beforeEach(() => {
  jest
    .mocked(noliVault)
    .mockReturnValue({ prepareCache, sealedWrite, sealedRead, addListener } as never);
  jest.mocked(openDatabaseAsync).mockResolvedValue({ databasePath: "db" } as never);
  prepareCache.mockReset();
  sealedWrite.mockClear();
  jest.mocked(openDatabaseAsync).mockClear();
});

const root = new Directory(Paths.document, "noli-storage");
const names = { database: "noli-cache.db", attachments: "attachments" };

describe("openProtectedStorage", () => {
  it.each(["locked", "unavailable"] as const)(
    "fails closed when the cache is %s: the database is never opened",
    async (state) => {
      prepareCache.mockResolvedValue({ state });
      const opening = openProtectedStorage(root, names);
      await expect(opening).rejects.toBeInstanceOf(ProtectedStorageUnavailable);
      await expect(opening).rejects.toMatchObject({ state });
      expect(openDatabaseAsync).not.toHaveBeenCalled();
    },
  );

  it("prepares the vault before opening the database in the same directory", async () => {
    const order: string[] = [];
    prepareCache.mockImplementation(async () => {
      order.push("prepare");
      return { state: "ready", discarded: "undecryptable" };
    });
    jest.mocked(openDatabaseAsync).mockImplementation(async () => {
      order.push("open");
      return { databasePath: "db" } as never;
    });
    const storage = await openProtectedStorage(root, names);
    expect(order).toEqual(["prepare", "open"]);
    expect(prepareCache).toHaveBeenCalledWith(root.uri, "noli-cache.db", "attachments");
    expect(openDatabaseAsync).toHaveBeenCalledWith("noli-cache.db", {}, root.uri);
    expect(storage.discarded).toBe("undecryptable");
    expect(storage.files).toBeInstanceOf(SealedFileStore);
  });

  it("never passes key material or a key pragma to SQLite", async () => {
    prepareCache.mockResolvedValue({ state: "ready", discarded: null });
    await openProtectedStorage(root, names);
    const calls = JSON.stringify(jest.mocked(openDatabaseAsync).mock.calls);
    expect(calls).not.toMatch(/key/i);
  });
});

describe("SealedFileStore", () => {
  it("writes and reads through the native vault, keeping the append flag", async () => {
    const store = new SealedFileStore(
      new Directory(Paths.document, "noli-storage", "attachments"),
      {
        sealedWrite,
        sealedRead,
      },
    );
    const bytes = new Uint8Array([9, 9]);
    await store.write("1.bin.part", bytes, { append: true });
    await store.write("1.bin", bytes);
    expect(sealedWrite).toHaveBeenNthCalledWith(1, "1.bin.part", bytes, true);
    expect(sealedWrite).toHaveBeenNthCalledWith(2, "1.bin", bytes, false);
    await expect(store.read("1.bin")).resolves.toEqual(new Uint8Array([1, 2, 3]));
  });
});
