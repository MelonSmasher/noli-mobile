import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Exit from "effect/Exit";
import { vi } from "vite-plus/test";
import { ProviderInstanceId } from "@noli/contracts";
import { RegistryContext } from "@effect/atom-react";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { decideFirstRunLaunch, firstRunHoldsSplash } from "../features/first-run/firstRunLaunch";

vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("../lib/runtime", async () => {
  const Layer = await import("effect/Layer");
  return {
    runtime: { runPromise: vi.fn() },
    layer: Layer.empty,
  };
});

import type { ResetSettings } from "../features/settings/resetSettings";
import {
  createMobilePreferencesState,
  readRetryDelayMs,
  readWhenNotInBackground,
} from "./preferences";
import { useAtomCommand } from "./use-atom-command";
import * as MobilePreferences from "../persistence/mobile-preferences";

function makePreferencesState(
  service: Omit<MobilePreferences.MobilePreferencesStore["Service"], "update" | "reset"> &
    Partial<Pick<MobilePreferences.MobilePreferencesStore["Service"], "update" | "reset">>,
) {
  const completeService = MobilePreferences.MobilePreferencesStore.of({
    ...service,
    reset:
      service.reset ??
      Effect.fail(new MobilePreferences.MobilePreferencesSaveError({ cause: "not reset here" })),
    update:
      service.update ??
      ((transform) =>
        service.load.pipe(
          Effect.flatMap((current) => service.savePatch(transform(current))),
          Effect.mapError((cause) =>
            cause._tag === "MobilePreferencesSaveError"
              ? cause
              : new MobilePreferences.MobilePreferencesSaveError({ cause }),
          ),
        )),
  });
  return createMobilePreferencesState(
    Atom.runtime(Layer.succeed(MobilePreferences.MobilePreferencesStore, completeService)),
  );
}

describe("stored mobile preferences", () => {
  it("keep the first run's completion, and drop one that isn't a boolean", () => {
    expect(MobilePreferences.sanitizePreferences({ firstRunCompleted: true })).toEqual({
      firstRunCompleted: true,
    });
    expect(
      MobilePreferences.sanitizePreferences({
        firstRunCompleted: "yes",
      } as unknown as MobilePreferences.Preferences),
    ).toEqual({});
    // A fresh install or the wipe stores nothing, so the first run reads as not done.
    expect(MobilePreferences.sanitizePreferences({}).firstRunCompleted).toBeUndefined();
  });

  it("keep every appearance mode, Day and night included, and drop an unknown one", () => {
    for (const themeMode of ["system", "light", "dark", "day-night"] as const) {
      expect(MobilePreferences.sanitizePreferences({ themeMode })).toEqual({ themeMode });
    }
    expect(
      MobilePreferences.sanitizePreferences({
        themeMode: "dusk",
      } as unknown as MobilePreferences.Preferences),
    ).toEqual({});
  });

  it("load an earlier build's copy that still names the removed fields, without them", () => {
    // Crash reports, connection traces and Connect onboarding opt-outs: upstream fields nothing read.
    const stored = JSON.parse(
      JSON.stringify({
        themeMode: "dark",
        firstRunCompleted: true,
        crashReportsEnabled: false,
        connectionTracesEnabled: false,
        connectOnboardingOptOutAccounts: ["account-1"],
      }),
    ) as MobilePreferences.Preferences;
    expect(MobilePreferences.sanitizePreferences(stored)).toEqual({
      themeMode: "dark",
      firstRunCompleted: true,
    });
  });

  it("go straight Home when erased with the cache while machines are still paired", () => {
    // Erasing the cache resets the preferences; paired machines are kept in secure storage.
    const erased = MobilePreferences.sanitizePreferences({});
    for (const pendingShare of [false, true]) {
      const decision = decideFirstRunLaunch({
        firstRunCompleted: erased.firstRunCompleted === true,
        hasMachines: true,
        sharesKnown: true,
        pendingShare,
      });
      expect(decision).toBe("paired");
      expect(firstRunHoldsSplash({ decision, routed: false })).toBe(false);
    }
  });
});

describe("mobile preferences state", () => {
  it.effect("keeps both favorites when the React command sends updates before a render", () =>
    Effect.gen(function* () {
      let persisted: MobilePreferences.Preferences = { modelFavorites: [] };
      const state = makePreferencesState({
        load: Effect.succeed(persisted),
        savePatch: (patch) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...patch };
            return persisted;
          }),
        update: (transform) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...transform(persisted) };
            return persisted;
          }),
      });
      const registry = AtomRegistry.make();
      const unmountPreferences = registry.mount(state.preferencesAtom);
      yield* AtomRegistry.getResult(registry, state.preferencesAtom, { suspendOnWaiting: true });

      function useSavePreferences() {
        return useAtomCommand(state.savePreferences, { reportFailure: false });
      }
      const setters: Array<ReturnType<typeof useSavePreferences>> = [];
      function CaptureSetter() {
        setters.push(useSavePreferences());
        return null;
      }
      renderToString(
        createElement(RegistryContext.Provider, { value: registry }, createElement(CaptureSetter)),
      );
      const savePreferences = setters[0]!;
      const provider = ProviderInstanceId.make("codex");
      const first = savePreferences({
        transform: (current) => ({
          modelFavorites: [...(current.modelFavorites ?? []), { provider, model: "astra" }],
        }),
      });
      const second = savePreferences({
        transform: (current) => ({
          modelFavorites: [...(current.modelFavorites ?? []), { provider, model: "sol" }],
        }),
      });
      yield* Effect.promise(() => Promise.all([first, second]));

      expect(persisted.modelFavorites).toEqual([
        { provider, model: "astra" },
        { provider, model: "sol" },
      ]);

      yield* Effect.promise(() =>
        savePreferences({
          transform: (current) => ({
            modelFavorites: (current.modelFavorites ?? []).filter(
              (favorite) => favorite.model !== "astra",
            ),
          }),
        }),
      );
      expect(persisted.modelFavorites).toEqual([{ provider, model: "sol" }]);

      expect(persisted.streamingHapticsEnabled).toBeUndefined();
      yield* Effect.promise(() => savePreferences({ streamingHapticsEnabled: true }));
      expect(persisted.streamingHapticsEnabled).toBe(true);
      yield* Effect.promise(() => savePreferences({ streamingHapticsEnabled: false }));
      expect(persisted.streamingHapticsEnabled).toBe(false);

      unmountPreferences();
      registry.dispose();
    }),
  );
});

describe("mobile preferences that can't be read", () => {
  it.effect("stay unread rather than empty, refuse saves, and load intact once read again", () =>
    Effect.gen(function* () {
      const persisted: MobilePreferences.Preferences = {
        firstRunCompleted: true,
        streamingHapticsEnabled: true,
      };
      let readable = false;
      let writes = 0;
      let resets = 0;
      let reports = 0;
      let reportShown!: () => void;
      const firstReport = new Promise<void>((resolve) => {
        reportShown = resolve;
      });
      let readOnReturn: (() => void) | null = null;
      const service = MobilePreferences.MobilePreferencesStore.of({
        load: Effect.suspend(() =>
          readable
            ? Effect.succeed(persisted)
            : Effect.fail(new MobilePreferences.MobilePreferencesLoadError({ cause: "locked" })),
        ),
        savePatch: (patch) =>
          Effect.sync(() => {
            writes += 1;
            return { ...persisted, ...patch };
          }),
        update: (transform) =>
          Effect.sync(() => {
            writes += 1;
            return { ...persisted, ...transform(persisted) };
          }),
        reset: Effect.sync(() => {
          resets += 1;
          return { reset: true, preferences: {} };
        }),
      });
      const layer = Layer.succeed(MobilePreferences.MobilePreferencesStore, service);
      const state = createMobilePreferencesState(Atom.runtime(layer), {
        // Only a return to the foreground reads again here; the backoff never comes due.
        delayMs: () => 3_600_000,
        after: () => () => undefined,
        onReturn: (read) => {
          readOnReturn = read;
          return () => {
            if (readOnReturn === read) readOnReturn = null;
          };
        },
        reportAfter: 1,
        report: () => {
          reports += 1;
          reportShown();
        },
      });
      const registry = AtomRegistry.make();
      const unmount = registry.mount(state.preferencesAtom);
      const settled = AtomRegistry.getResult(registry, state.preferencesAtom, {
        suspendOnWaiting: true,
      });

      // Unreadable: a failure, never empty defaults that would read as a fresh install.
      expect(Exit.isFailure(yield* Effect.exit(settled))).toBe(true);
      expect(AsyncResult.isFailure(registry.get(state.preferencesAtom))).toBe(true);
      yield* Effect.promise(() => firstReport);
      expect(reports).toBe(1);

      // A save meanwhile is refused and never reaches the store.
      const saved = yield* Effect.exit(
        state.save({ streamingHapticsEnabled: false }, registry).pipe(Effect.provide(layer)),
      );
      expect(Exit.isFailure(saved)).toBe(true);
      expect(writes).toBe(0);

      // Back in the foreground the read succeeds: everything stored is there, first run included.
      readable = true;
      expect(readOnReturn).not.toBeNull();
      readOnReturn!();
      expect(yield* settled).toEqual(persisted);

      yield* state.save({ streamingHapticsEnabled: false }, registry).pipe(Effect.provide(layer));
      expect(writes).toBe(1);
      expect(reports).toBe(1);
      // Failed reads, the report and the recovery never discard the stored copy by themselves.
      expect(resets).toBe(0);

      unmount();
      registry.dispose();
    }),
  );

  it.effect("reset only when the user asks, then load the defaults and save again", () =>
    Effect.gen(function* () {
      let stored: MobilePreferences.Preferences | null = null;
      let resets = 0;
      let writes = 0;
      let readOnReturn: (() => void) | null = null;
      let reportShown!: (reset: ResetSettings) => void;
      const reported = new Promise<ResetSettings>((resolve) => {
        reportShown = resolve;
      });
      const service = MobilePreferences.MobilePreferencesStore.of({
        load: Effect.suspend(() =>
          stored === null
            ? Effect.fail(new MobilePreferences.MobilePreferencesLoadError({ cause: "corrupt" }))
            : Effect.succeed(stored),
        ),
        savePatch: (patch) =>
          Effect.sync(() => {
            writes += 1;
            stored = { ...stored, ...patch };
            return stored;
          }),
        update: (transform) =>
          Effect.sync(() => {
            writes += 1;
            stored = { ...stored, ...transform(stored ?? {}) };
            return stored;
          }),
        reset: Effect.sync(() => {
          resets += 1;
          stored = { firstRunCompleted: true };
          return { reset: true, preferences: stored };
        }),
      });
      const layer = Layer.succeed(MobilePreferences.MobilePreferencesStore, service);
      const state = createMobilePreferencesState(Atom.runtime(layer), {
        delayMs: () => 3_600_000,
        after: () => () => undefined,
        onReturn: (read) => {
          readOnReturn = read;
          return () => {
            if (readOnReturn === read) readOnReturn = null;
          };
        },
        reportAfter: 1,
        report: (reset) => reportShown(reset),
      });
      const registry = AtomRegistry.make();
      const unmount = registry.mount(state.preferencesAtom);
      const settled = () =>
        AtomRegistry.getResult(registry, state.preferencesAtom, { suspendOnWaiting: true });

      expect(Exit.isFailure(yield* Effect.exit(settled()))).toBe(true);
      const reset = yield* Effect.promise(() => reported);
      // More failed reads, and still nothing discarded: only the user's tap resets.
      readOnReturn!();
      expect(Exit.isFailure(yield* Effect.exit(settled()))).toBe(true);
      expect(resets).toBe(0);

      expect(yield* Effect.promise(reset)).toBe("reset");
      expect(resets).toBe(1);
      // The defaults, with the first run still completed, so Welcome doesn't open again.
      expect(yield* settled()).toEqual({ firstRunCompleted: true });
      yield* state.save({ baseFontSize: 19 }, registry).pipe(Effect.provide(layer));
      expect(writes).toBe(1);
      expect(yield* settled()).toEqual({ firstRunCompleted: true, baseFontSize: 19 });

      unmount();
      registry.dispose();
    }),
  );

  it.effect("read again after each backoff, and stop once a read succeeds", () =>
    Effect.gen(function* () {
      let failuresLeft = 3;
      const scheduled: Array<{ ms: number; read: () => void; cancelled: boolean }> = [];
      const service = MobilePreferences.MobilePreferencesStore.of({
        load: Effect.suspend(() => {
          if (failuresLeft === 0) return Effect.succeed({ firstRunCompleted: true });
          failuresLeft -= 1;
          return Effect.fail(new MobilePreferences.MobilePreferencesLoadError({ cause: "busy" }));
        }),
        savePatch: () => Effect.die("not saved here"),
        update: () => Effect.die("not saved here"),
        reset: Effect.die("not reset here"),
      });
      const state = createMobilePreferencesState(
        Atom.runtime(Layer.succeed(MobilePreferences.MobilePreferencesStore, service)),
        {
          delayMs: readRetryDelayMs,
          after: (ms, read) => {
            const timer = { ms, read, cancelled: false };
            scheduled.push(timer);
            return () => {
              timer.cancelled = true;
            };
          },
          onReturn: () => () => undefined,
          reportAfter: 10,
          report: () => undefined,
        },
      );
      const registry = AtomRegistry.make();
      const unmount = registry.mount(state.preferencesAtom);
      const settled = () =>
        AtomRegistry.getResult(registry, state.preferencesAtom, { suspendOnWaiting: true });

      expect(Exit.isFailure(yield* Effect.exit(settled()))).toBe(true);
      for (let failures = 1; failures < 3; failures += 1) {
        expect(scheduled.at(-1)?.ms).toBe(readRetryDelayMs(failures));
        scheduled.at(-1)!.read();
        expect(Exit.isFailure(yield* Effect.exit(settled()))).toBe(true);
      }
      expect(scheduled.map((timer) => timer.ms)).toEqual([1_000, 2_000, 4_000]);
      scheduled.at(-1)!.read();
      expect(yield* settled()).toEqual({ firstRunCompleted: true });
      // Every timer is cancelled once replaced or once a read succeeds, and none follows success.
      expect(scheduled).toHaveLength(3);
      expect(scheduled.every((timer) => timer.cancelled)).toBe(true);

      unmount();
      registry.dispose();
    }),
  );

  it("skips a read due in the background, not one due in a passing inactive state", () => {
    let state = "active";
    const due: Array<{ readonly ms: number; readonly run: () => void }> = [];
    const after = readWhenNotInBackground(
      () => state,
      (run, ms) => {
        due.push({ ms, run });
        return () => undefined;
      },
    );
    const read = vi.fn();
    for (const [dueIn, reads] of [
      ["active", 1],
      ["inactive", 2],
      ["background", 2],
    ] as const) {
      after(1_000, read);
      state = dueIn;
      due.at(-1)!.run();
      expect(read).toHaveBeenCalledTimes(reads);
    }
    expect(due.map((timer) => timer.ms)).toEqual([1_000, 1_000, 1_000]);
  });

  it("hands back the cancel of the timer it schedules", () => {
    const cancel = () => undefined;
    const after = readWhenNotInBackground(
      () => "active",
      () => cancel,
    );
    expect(after(1_000, () => undefined)).toBe(cancel);
  });

  it("waits twice as long after each failed read, up to 15 seconds", () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(readRetryDelayMs)).toEqual([
      1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000,
    ]);
  });
});
