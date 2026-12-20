import {
  createRuntimeCommand,
  runAtomCommand,
  type AtomCommandResult,
} from "@noli/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import { Alert, AppState } from "react-native";

import {
  reportUnreadableSettings,
  type ResetOutcome,
  type ResetSettings,
} from "../features/settings/resetSettings";
import { subscribeAppReturn } from "../lib/appState";
import * as MobilePreferences from "../persistence/mobile-preferences";
import * as Runtime from "../lib/runtime";

interface OptimisticPreferences {
  readonly values: Partial<MobilePreferences.Preferences>;
  readonly versions: Partial<Record<keyof MobilePreferences.Preferences, number>>;
}

type PreferencesUpdate =
  | Partial<MobilePreferences.Preferences>
  | {
      readonly transform: (
        current: MobilePreferences.Preferences,
      ) => Partial<MobilePreferences.Preferences>;
    };

/** How the preferences are read again after a failed read, and how the user is told. */
export interface PreferencesReadRetry {
  /** The wait before the next read, after `failures` failed reads in a row. */
  readonly delayMs: (failures: number) => number;
  /**
   * Runs `read` after `ms`, and returns what cancels it. It may skip the read only in a state that
   * `onReturn` is sure to read on leaving, or reads would stop for good.
   */
  readonly after: (ms: number, read: () => void) => () => void;
  /** Calls `retry` each time the app comes back to the foreground; returns an unsubscribe. */
  readonly onReturn: (retry: () => void) => () => void;
  /**
   * After this many failed reads in a row, `report` is called, once per launch. `reset` replaces
   * an unreadable stored copy with the defaults; only the user's confirmation calls it.
   */
  readonly reportAfter: number;
  readonly report: (reset: ResetSettings) => void;
}

/**
 * Keep optimistic patches separate so hydration cannot overwrite pending writes. Unreadable stored
 * preferences stay a failure, never empty defaults, and saves are refused meanwhile (not queued: a
 * change made against the defaults on screen would overwrite stored values once replayed).
 */
export function createMobilePreferencesState(
  runtime: Atom.AtomRuntime<MobilePreferences.MobilePreferencesStore>,
  retry: PreferencesReadRetry = defaultReadRetry,
) {
  const storedPreferencesAtom = runtime
    .atom(MobilePreferences.MobilePreferencesStore.pipe(Effect.flatMap((store) => store.load)))
    .pipe(Atom.keepAlive, Atom.withLabel("mobile:preferences:stored"));

  const optimisticPatchAtom = Atom.make<OptimisticPreferences>({ values: {}, versions: {} }).pipe(
    Atom.keepAlive,
    Atom.withLabel("mobile:preferences:optimistic-patch"),
  );
  const confirmedPreferencesAtom = Atom.make<MobilePreferences.Preferences>({}).pipe(
    Atom.keepAlive,
    Atom.withLabel("mobile:preferences:confirmed"),
  );

  const reset = Effect.fn("MobilePreferencesState.reset")(function* (
    _: void,
    registry: AtomRegistry.AtomRegistry,
  ) {
    const store = yield* MobilePreferences.MobilePreferencesStore;
    const outcome = yield* store.reset;
    // A copy kept because it reads again keeps any change saved or in flight since.
    if (outcome.reset) {
      registry.set(optimisticPatchAtom, { values: {}, versions: {} });
      registry.set(confirmedPreferencesAtom, {});
    }
    registry.refresh(storedPreferencesAtom);
    return outcome;
  });
  const resetPreferences = createRuntimeCommand(runtime, {
    label: "mobile:preferences:reset",
    execute: reset,
  });

  let failedReads = 0;
  let reported = false;
  const readRetryAtom = Atom.make((get) => {
    const stored = get(storedPreferencesAtom);
    if (stored.waiting) return;
    if (!AsyncResult.isFailure(stored)) {
      failedReads = 0;
      return;
    }
    failedReads += 1;
    if (failedReads === 1) {
      console.warn("[mobile-preferences] could not read the stored preferences", stored.cause);
    }
    if (!reported && failedReads >= retry.reportAfter) {
      reported = true;
      const registry = get.registry;
      // Outside this computation, and caught: an alert that throws must not fail every
      // preferences reader, nor reach the global error handler.
      queueMicrotask(() => {
        try {
          retry.report(() =>
            runAtomCommand(registry, resetPreferences, undefined).then(resetOutcome),
          );
        } catch (error) {
          console.warn("[mobile-preferences] could not report unreadable preferences", error);
        }
      });
    }
    const read = () => get.refresh(storedPreferencesAtom);
    const cancel = retry.after(retry.delayMs(failedReads), read);
    const unsubscribe = retry.onReturn(read);
    get.addFinalizer(() => {
      cancel();
      unsubscribe();
    });
  }).pipe(Atom.keepAlive, Atom.withLabel("mobile:preferences:read-retry"));

  let nextPatchVersion = 0;

  const preferencesAtom = Atom.make((get) => {
    get(readRetryAtom);
    const stored = get(storedPreferencesAtom);
    const confirmed = get(confirmedPreferencesAtom);
    const optimistic = get(optimisticPatchAtom);
    return AsyncResult.map(stored, (preferences) => ({
      ...preferences,
      ...confirmed,
      ...optimistic.values,
    }));
  }).pipe(Atom.keepAlive, Atom.withLabel("mobile:preferences"));

  const settlePatch = (
    registry: AtomRegistry.AtomRegistry,
    patch: Partial<MobilePreferences.Preferences>,
    version: number,
  ) => {
    const optimistic = registry.get(optimisticPatchAtom);
    const values = { ...optimistic.values } as Record<string, unknown>;
    const versions = { ...optimistic.versions } as Record<string, unknown>;
    for (const key of Object.keys(patch) as Array<keyof MobilePreferences.Preferences>) {
      if (optimistic.versions[key] === version) {
        delete values[key];
        delete versions[key];
      }
    }
    registry.set(optimisticPatchAtom, {
      values: values as Partial<MobilePreferences.Preferences>,
      versions: versions as Partial<Record<keyof MobilePreferences.Preferences, number>>,
    });
  };

  // The optimistic patch lands when a save starts, before the store finishes writing.
  const stage = (update: PreferencesUpdate, registry: AtomRegistry.AtomRegistry) => {
    const currentPreferences = registry.get(preferencesAtom);
    const patch =
      "transform" in update
        ? update.transform(
            AsyncResult.isSuccess(currentPreferences) ? currentPreferences.value : {},
          )
        : update;
    const version = ++nextPatchVersion;
    const current = registry.get(optimisticPatchAtom);
    const versions = { ...current.versions };
    for (const key of Object.keys(patch) as Array<keyof MobilePreferences.Preferences>) {
      versions[key] = version;
    }
    registry.set(optimisticPatchAtom, { values: { ...current.values, ...patch }, versions });
    return { patch, version } as const;
  };

  const save = Effect.fn("MobilePreferencesState.save")(function* (
    update: PreferencesUpdate,
    registry: AtomRegistry.AtomRegistry,
  ) {
    const store = yield* MobilePreferences.MobilePreferencesStore;
    const stored = registry.get(storedPreferencesAtom);
    if (AsyncResult.isFailure(stored)) {
      // Unreadable: a change made against the defaults on screen is not saved over the stored ones.
      return yield* new MobilePreferences.MobilePreferencesSaveError({
        cause: new MobilePreferences.MobilePreferencesUnreadable({ cause: stored.cause }),
      });
    }
    const staged = yield* Effect.sync(() => stage(update, registry));
    return yield* (
      "transform" in update ? store.update(update.transform) : store.savePatch(staged.patch)
    ).pipe(
      Effect.tap((saved) => Effect.sync(() => registry.set(confirmedPreferencesAtom, saved))),
      Effect.ensuring(Effect.sync(() => settlePatch(registry, staged.patch, staged.version))),
    );
  });

  // One command gives every caller its own settled result, even when saves overlap.
  const savePreferences = createRuntimeCommand(runtime, {
    label: "mobile:preferences:save",
    execute: save,
  });

  return { preferencesAtom, save, savePreferences, resetPreferences } as const;
}

/** What a reset command's result tells the user: reset, kept because it reads again, or failed. */
export function resetOutcome(
  result: AtomCommandResult<MobilePreferences.PreferencesReset, unknown>,
): ResetOutcome {
  if (!AsyncResult.isSuccess(result)) return "failed";
  return result.value.reset ? "reset" : "readable";
}

/** The wait before reading again after `failures` failed reads in a row: doubling, up to 15 s. */
export function readRetryDelayMs(failures: number): number {
  return Math.min(15_000, 1_000 * 2 ** (failures - 1));
}

const scheduleTimeout = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/**
 * A due read waits while the app is in the background: the return to the foreground reads anyway.
 * Only the background: a passing "inactive" is no return, so a read skipped then would never come.
 */
export function readWhenNotInBackground(
  appState: () => string | null | undefined,
  schedule: (run: () => void, ms: number) => () => void = scheduleTimeout,
): PreferencesReadRetry["after"] {
  return (ms, read) =>
    schedule(() => {
      if (appState() !== "background") read();
    }, ms);
}

const defaultReadRetry: PreferencesReadRetry = {
  delayMs: readRetryDelayMs,
  after: readWhenNotInBackground(() => AppState.currentState),
  onReturn: (retry) => subscribeAppReturn(retry),
  reportAfter: 3,
  // The system alert: the app's own dialog host may not be mounted this early.
  report: (reset) => reportUnreadableSettings(Alert.alert, reset),
};

const mobilePreferencesRuntime = Atom.runtime(Runtime.layer);
const mobilePreferencesState = createMobilePreferencesState(mobilePreferencesRuntime);

export const mobilePreferencesAtom = mobilePreferencesState.preferencesAtom;
export const saveMobilePreferences = mobilePreferencesState.savePreferences;
export const resetMobilePreferences = mobilePreferencesState.resetPreferences;
/** Stored preferences that can't be read: the defaults show, and saves are refused. */
export const mobilePreferencesUnreadableAtom = Atom.make((get) =>
  AsyncResult.isFailure(get(mobilePreferencesAtom)),
);
export const usageLimitsShowUsedAtom = Atom.make((get): boolean | null => {
  const preferences = get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences) || preferences.waiting) return null;
  return preferences.value.usageLimitsShowUsed === true;
});
