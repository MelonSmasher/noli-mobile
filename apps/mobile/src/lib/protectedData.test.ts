import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  available: false,
  checkRejects: false,
  unlockListeners: new Set<() => void>(),
  appStateListeners: new Set<(state: string) => void>(),
  isProtectedDataAvailable: vi.fn<() => Promise<boolean>>(),
  readStorage: vi.fn<() => Promise<void>>(),
}));

vi.mock("../../modules/noli-storage", () => ({
  noliStorage: () => ({
    isProtectedDataAvailable: mocks.isProtectedDataAvailable,
    addListener: (_event: string, listener: () => void) => {
      mocks.unlockListeners.add(listener);
      return { remove: () => mocks.unlockListeners.delete(listener) };
    },
  }),
}));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mocks.appStateListeners.add(listener);
      return { remove: () => mocks.appStateListeners.delete(listener) };
    },
  },
}));

vi.mock("../persistence/layer", async () => {
  const Effect = await import("effect/Effect");
  const Layer = await import("effect/Layer");
  return { layer: Layer.effectDiscard(Effect.promise(mocks.readStorage)) };
});
vi.mock("expo-crypto", () => ({
  getRandomBytes: (length: number) => new Uint8Array(length),
}));
vi.mock("@noli/client-runtime/rpc", async () => {
  const Layer = await import("effect/Layer");
  return { layerRemoteHttpClient: () => Layer.empty };
});

async function flush() {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

let runtime: typeof import("./runtime").runtime | undefined;

beforeEach(() => {
  vi.resetModules();
  mocks.available = false;
  mocks.checkRejects = false;
  mocks.unlockListeners.clear();
  mocks.appStateListeners.clear();
  mocks.isProtectedDataAvailable.mockReset().mockImplementation(async () => {
    if (mocks.checkRejects) throw new Error("Protected data check unavailable.");
    return mocks.available;
  });
  mocks.readStorage.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  await runtime?.dispose();
  runtime = undefined;
});

describe("protected data", () => {
  it("stops waiting and removes its listeners when the wait is aborted", async () => {
    const { waitForProtectedData } = await import("./protectedData");
    const controller = new AbortController();
    const wait = waitForProtectedData(controller.signal);
    await flush();
    expect(mocks.unlockListeners.size).toBe(1);
    expect(mocks.appStateListeners.size).toBe(1);
    controller.abort(new Error("cancelled"));
    await expect(wait).rejects.toThrow("cancelled");
    expect(mocks.unlockListeners.size).toBe(0);
    expect(mocks.appStateListeners.size).toBe(0);
  });

  it("is ready at once when the native check says so", async () => {
    mocks.available = true;
    const { waitForProtectedData } = await import("./protectedData");
    await waitForProtectedData();
    expect(mocks.unlockListeners.size).toBe(0);
    expect(mocks.appStateListeners.size).toBe(0);
  });

  it.each([{ checkRejects: false }, { checkRejects: true }])(
    "waits for the native unlock event on a locked launch (failed check: $checkRejects)",
    async ({ checkRejects }) => {
      mocks.checkRejects = checkRejects;
      const { waitForProtectedData } = await import("./protectedData");
      let ready = false;
      const waiting = waitForProtectedData().then(() => (ready = true));
      await flush();
      expect(ready).toBe(false);

      // Activation alone proves nothing: the native check still says no.
      for (const listener of mocks.appStateListeners) listener("active");
      await flush();
      expect(ready).toBe(false);

      for (const listener of mocks.unlockListeners) listener();
      await waiting;
      expect(mocks.unlockListeners.size).toBe(0);
      expect(mocks.appStateListeners.size).toBe(0);
    },
  );

  it("asks the native check again on a return to the foreground, in case an event was missed", async () => {
    const { waitForProtectedData } = await import("./protectedData");
    const waiting = waitForProtectedData();
    await flush();
    mocks.available = true;
    for (const listener of mocks.appStateListeners) listener("active");
    await waiting;
    expect(mocks.isProtectedDataAvailable).toHaveBeenCalledTimes(2);
  });

  it("is settled for the rest of the launch once readable", async () => {
    mocks.available = true;
    const { whenProtectedDataAvailable } = await import("./protectedData");
    await whenProtectedDataAvailable();
    mocks.available = false;
    await whenProtectedDataAvailable();
    expect(mocks.isProtectedDataAvailable).toHaveBeenCalledOnce();
  });
});

describe("the runtime's storage", () => {
  it("stays closed until the storage gate passes, without failing its build", async () => {
    ({ runtime } = await import("./runtime"));
    const startup = runtime.runPromiseExit(Effect.succeed("ready"));

    await flush();
    expect(mocks.readStorage).not.toHaveBeenCalled();

    const wipe = Promise.withResolvers<void>();
    const { storageGate } = await import("./storageGate");
    void storageGate.start({
      waitForProtectedData: async () => {},
      whenBackstopHolds: async () => {},
      runLegacyWipe: () => wipe.promise,
      openStorage: async () => ({
        state: "ready",
        storage: { database: {} as never, discarded: null, sealedDirectoryUri: "file:///sealed" },
      }),
      onRetrySignal: () => ({ remove: () => {} }),
      onStuck: () => {},
      warn: () => {},
    });
    await flush();
    expect(mocks.readStorage).not.toHaveBeenCalled();

    wipe.resolve();
    expect(await startup).toMatchObject({ _tag: "Success", value: "ready" });
    expect(await runtime.runPromise(Effect.succeed("still ready"))).toBe("still ready");
    expect(mocks.readStorage).toHaveBeenCalledOnce();
  });
});
