import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => {
  const values = new Map<string, string>();
  let preferencesJson: string | null = null;
  let preferencesUpdatedAt = 0;
  let loadPreferencesFails = false;
  let savePreferencesFails = false;
  let unreadableSecureKey: string | null = null;
  let undeletableSecureKey: string | null = null;
  return {
    clear: () => {
      values.clear();
      preferencesJson = null;
      preferencesUpdatedAt = 0;
      loadPreferencesFails = false;
      savePreferencesFails = false;
      unreadableSecureKey = null;
      undeletableSecureKey = null;
    },
    getStoredValue: (key: string) => values.get(key) ?? null,
    getPreferencesJson: () => preferencesJson,
    setPreferencesJson: (value: string, updatedAt: number) => {
      preferencesJson = value;
      preferencesUpdatedAt = updatedAt;
    },
    setDatabaseFailures: (load: boolean, save: boolean) => {
      loadPreferencesFails = load;
      savePreferencesFails = save;
    },
    setSecureStoreReadFailure: (key: string | null) => {
      unreadableSecureKey = key;
    },
    setSecureStoreDeleteFailure: (key: string | null) => {
      undeletableSecureKey = key;
    },
    getItemAsync: vi.fn((key: string) =>
      key === unreadableSecureKey
        ? Promise.reject(new Error("keychain unavailable"))
        : Promise.resolve(values.get(key) ?? null),
    ),
    // Writing or deleting an item that can't be decrypted replaces it, as on a device.
    setItemAsync: vi.fn((key: string, value: string) => {
      values.set(key, value);
      if (key === unreadableSecureKey) unreadableSecureKey = null;
      return Promise.resolve();
    }),
    deleteItemAsync: vi.fn((key: string) => {
      if (key === undeletableSecureKey) return Promise.reject(new Error("keychain unavailable"));
      values.delete(key);
      if (key === unreadableSecureKey) unreadableSecureKey = null;
      return Promise.resolve();
    }),
    database: {
      closeAsync: vi.fn(() => Promise.resolve()),
      execAsync: vi.fn(() => Promise.resolve()),
      withExclusiveTransactionAsync: vi.fn(
        (run: (transaction: { execAsync: () => Promise<void> }) => Promise<void>) =>
          run({ execAsync: () => Promise.resolve() }),
      ),
      getFirstAsync: vi.fn((sql: string) => {
        if (sql.includes("PRAGMA user_version")) {
          return Promise.resolve({ user_version: 1 });
        }
        if (loadPreferencesFails) {
          return Promise.reject(new Error("database unavailable"));
        }
        return Promise.resolve(
          preferencesJson === null
            ? null
            : { payload: preferencesJson, updatedAt: preferencesUpdatedAt },
        );
      }),
      runAsync: vi.fn((_sql: string, payload?: unknown, updatedAt?: unknown) => {
        if (savePreferencesFails) {
          return Promise.reject(new Error("database unavailable"));
        }
        if (typeof payload === "string") {
          preferencesJson = payload;
        }
        if (typeof updatedAt === "number") {
          preferencesUpdatedAt = updatedAt;
        }
        return Promise.resolve();
      }),
    },
  };
});

vi.mock("expo", () => ({
  requireOptionalNativeModule: () => null,
}));

vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  deleteItemAsync: mocks.deleteItemAsync,
  getItemAsync: mocks.getItemAsync,
  setItemAsync: mocks.setItemAsync,
}));

vi.mock("expo-crypto", () => ({
  getRandomBytes: vi.fn(() => new Uint8Array(16)),
}));

vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: {} } },
}));

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  Platform: {
    OS: "ios",
  },
}));

import { loadPreferences, resetPreferences, savePreferencesPatch } from "../persistence/imperative";
import { openStorageGateForTests } from "./storageGate.test-support";

void openStorageGateForTests(mocks.database);

describe("mobile connection storage", () => {
  beforeEach(() => {
    mocks.clear();
    vi.clearAllMocks();
  });

  it("persists tab order locally and retains it when another preference changes", async () => {
    const navigationTabOrder = ["usage", "threads", "pullRequests"];
    const hiddenNavigationTabs = ["issues", "home"];
    await savePreferencesPatch({ navigationTabOrder, hiddenNavigationTabs });
    await savePreferencesPatch({ baseFontSize: 19 });
    await expect(loadPreferences()).resolves.toEqual({
      navigationTabOrder,
      hiddenNavigationTabs,
      baseFontSize: 19,
    });
  });

  it("starts a first install from the defaults", async () => {
    await expect(loadPreferences()).resolves.toEqual({});
    await expect(savePreferencesPatch({ firstRunCompleted: true })).resolves.toEqual({
      firstRunCompleted: true,
    });
  });

  it("falls back to secure storage when SQLite can read but cannot save preferences", async () => {
    mocks.setDatabaseFailures(false, true);
    await expect(savePreferencesPatch({ baseFontSize: 19 })).resolves.toEqual({ baseFontSize: 19 });
    const fallback = JSON.parse(mocks.getStoredValue("noli.preferences.fallback") ?? "") as {
      readonly payload: string;
      readonly updatedAt: number;
    };
    expect(JSON.parse(fallback.payload)).toEqual({ baseFontSize: 19 });
    expect(fallback.updatedAt).toEqual(expect.any(Number));
  });

  it.each([
    ["no fallback was saved", false],
    ["the fallback can't be read either", true],
  ])(
    "refuses to save preferences SQLite cannot read when %s, and finds them intact once it can",
    async (_case, fallbackUnreadable) => {
      mocks.setPreferencesJson(JSON.stringify({ firstRunCompleted: true, baseFontSize: 17 }), 10);
      mocks.setDatabaseFailures(true, true);
      mocks.setSecureStoreReadFailure(fallbackUnreadable ? "noli.preferences.fallback" : null);
      await expect(loadPreferences()).rejects.toBeDefined();
      await expect(savePreferencesPatch({ baseFontSize: 19 })).rejects.toBeDefined();
      // Nothing was written over them: not to SQLite, and no fallback to win on the next read.
      expect(mocks.getStoredValue("noli.preferences.fallback")).toBeNull();
      expect(JSON.parse(mocks.getPreferencesJson() ?? "")).toEqual({
        firstRunCompleted: true,
        baseFontSize: 17,
      });

      mocks.setDatabaseFailures(false, false);
      mocks.setSecureStoreReadFailure(null);
      await expect(loadPreferences()).resolves.toEqual({
        firstRunCompleted: true,
        baseFontSize: 17,
      });
      await expect(savePreferencesPatch({ baseFontSize: 19 })).resolves.toEqual({
        firstRunCompleted: true,
        baseFontSize: 19,
      });
    },
  );

  it("does not save over a newer fallback it cannot read", async () => {
    mocks.setPreferencesJson(JSON.stringify({ baseFontSize: 17 }), 10);
    const fallback = JSON.stringify({
      payload: JSON.stringify({ firstRunCompleted: true, baseFontSize: 23 }),
      updatedAt: 40,
    });
    await mocks.setItemAsync("noli.preferences.fallback", fallback);
    mocks.setSecureStoreReadFailure("noli.preferences.fallback");
    await expect(loadPreferences()).rejects.toBeDefined();
    await expect(savePreferencesPatch({ baseFontSize: 19 })).rejects.toBeDefined();
    expect(mocks.getStoredValue("noli.preferences.fallback")).toBe(fallback);
    expect(JSON.parse(mocks.getPreferencesJson() ?? "")).toEqual({ baseFontSize: 17 });

    mocks.setSecureStoreReadFailure(null);
    await expect(loadPreferences()).resolves.toEqual({ firstRunCompleted: true, baseFontSize: 23 });
  });

  const defaults = { firstRunCompleted: true, language: "system" };
  const resetToDefaults = { reset: true, preferences: defaults };

  it("resets preferences it can't read to the defaults, and saves again after", async () => {
    mocks.setPreferencesJson(JSON.stringify({ firstRunCompleted: true, baseFontSize: 17 }), 10);
    await mocks.setItemAsync("noli.preferences.fallback", "corrupt");
    mocks.setSecureStoreReadFailure("noli.preferences.fallback");
    await expect(loadPreferences()).rejects.toBeDefined();

    await expect(resetPreferences()).resolves.toEqual(resetToDefaults);
    // Both copies replaced: the database's row, and the fallback that kept every read failing.
    expect(mocks.getStoredValue("noli.preferences.fallback")).toBeNull();
    expect(JSON.parse(mocks.getPreferencesJson() ?? "")).toEqual(defaults);
    await expect(savePreferencesPatch({ baseFontSize: 19 })).resolves.toEqual({
      ...defaults,
      baseFontSize: 19,
    });
  });

  it("resets when SQLite writes but never reads, and saves keep a copy that reads", async () => {
    mocks.setPreferencesJson(JSON.stringify({ baseFontSize: 17 }), 10);
    mocks.setDatabaseFailures(true, false);
    await expect(loadPreferences()).rejects.toBeDefined();

    await expect(resetPreferences()).resolves.toEqual(resetToDefaults);
    await expect(savePreferencesPatch({ baseFontSize: 19 })).resolves.toEqual({
      ...defaults,
      baseFontSize: 19,
    });
    await expect(loadPreferences()).resolves.toEqual({ ...defaults, baseFontSize: 19 });

    mocks.setDatabaseFailures(false, false);
    await expect(loadPreferences()).resolves.toEqual({ ...defaults, baseFontSize: 19 });
    expect(mocks.getStoredValue("noli.preferences.fallback")).toBeNull();
  });

  it("resets into the fallback when SQLite can't be written, which wins once it can", async () => {
    mocks.setPreferencesJson(JSON.stringify({ baseFontSize: 17 }), 10);
    mocks.setDatabaseFailures(true, true);
    await mocks.setItemAsync("noli.preferences.fallback", "corrupt");
    mocks.setSecureStoreReadFailure("noli.preferences.fallback");
    await expect(loadPreferences()).rejects.toBeDefined();

    await expect(resetPreferences()).resolves.toEqual(resetToDefaults);
    await expect(loadPreferences()).resolves.toEqual(defaults);

    mocks.setDatabaseFailures(false, false);
    await expect(loadPreferences()).resolves.toEqual(defaults);
    expect(JSON.parse(mocks.getPreferencesJson() ?? "")).toEqual(defaults);
    expect(mocks.getStoredValue("noli.preferences.fallback")).toBeNull();
  });

  it("keeps preferences that read again by the time a reset is confirmed", async () => {
    const stored = JSON.stringify({ firstRunCompleted: true, baseFontSize: 17 });
    mocks.setPreferencesJson(stored, 10);

    await expect(resetPreferences()).resolves.toEqual({
      reset: false,
      preferences: { firstRunCompleted: true, baseFontSize: 17 },
    });
    expect(mocks.getPreferencesJson()).toBe(stored);
    expect(mocks.getStoredValue("noli.preferences.fallback")).toBeNull();
  });

  it("overwrites a fallback it can't remove, so it never stands in with older preferences", async () => {
    mocks.setPreferencesJson(JSON.stringify({ baseFontSize: 17 }), 10);
    await mocks.setItemAsync(
      "noli.preferences.fallback",
      JSON.stringify({ payload: JSON.stringify({ baseFontSize: 15 }), updatedAt: 5 }),
    );
    mocks.setSecureStoreDeleteFailure("noli.preferences.fallback");

    await expect(loadPreferences()).resolves.toEqual({ baseFontSize: 17 });
    // The load that found it older already overwrote it with the database's copy.
    const overwritten = JSON.parse(mocks.getStoredValue("noli.preferences.fallback") ?? "") as {
      readonly payload: string;
      readonly updatedAt: number;
    };
    expect(JSON.parse(overwritten.payload)).toEqual({ baseFontSize: 17 });
    expect(overwritten.updatedAt).toBe(10);
    await expect(savePreferencesPatch({ baseFontSize: 19 })).resolves.toEqual({ baseFontSize: 19 });

    // The database becomes unreadable: the fallback stands in with the newest copy, not 15.
    mocks.setDatabaseFailures(true, true);
    await expect(loadPreferences()).resolves.toEqual({ baseFontSize: 19 });
  });

  it("reads the fallback saved while SQLite could not be read", async () => {
    mocks.setDatabaseFailures(true, false);
    await mocks.setItemAsync(
      "noli.preferences.fallback",
      JSON.stringify({ payload: JSON.stringify({ baseFontSize: 23 }), updatedAt: 40 }),
    );
    await expect(loadPreferences()).resolves.toEqual({ baseFontSize: 23 });
  });

  it("discards malformed saved PR and issue views without discarding other preferences", async () => {
    const validView = {
      id: "reviewing",
      name: "Review queue",
      environmentId: null,
      query: "bug",
      controls: { state: "open", involvement: "reviewing", filters: {}, sort: "updated" },
    } as const;
    const validIssueView = {
      id: "assigned",
      name: "Assigned",
      query: "",
      state: "open",
      involvement: "assigned",
      sort: "updated",
      labels: ["bug"],
      assignee: { login: "octocat", name: null },
    } as const;
    const projectIssueView = {
      ...validIssueView,
      id: "project-assigned",
      name: "Project assigned",
      projectId: "proj-1",
      projectEnvironmentId: "env-1",
    } as const;
    mocks.setPreferencesJson(
      JSON.stringify({
        baseFontSize: 17,
        pullRequestSavedViews: [
          validView,
          {
            ...validView,
            id: "invalid",
            name: "Broken",
            controls: { ...validView.controls, sort: "unknown" },
          },
        ],
        issueSavedViews: [
          validIssueView,
          projectIssueView,
          { ...validIssueView, id: "invalid", involvement: "x" },
          { ...validIssueView, id: "invalid-project", projectId: "" },
        ],
      }),
      10,
    );
    expect(await loadPreferences()).toEqual({
      baseFontSize: 17,
      pullRequestSavedViews: [validView],
      issueSavedViews: [validIssueView, projectIssueView],
    });
  });

  it("keeps SQLite authoritative when stale legacy preferences remain", async () => {
    mocks.setPreferencesJson(JSON.stringify({ baseFontSize: 21 }), 30);
    await mocks.setItemAsync("noli.preferences", JSON.stringify({ baseFontSize: 19 }));

    await expect(loadPreferences()).resolves.toEqual({ baseFontSize: 21 });
    expect(JSON.parse(mocks.getPreferencesJson() ?? "")).toEqual({ baseFontSize: 21 });
  });
});
