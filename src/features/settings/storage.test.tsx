import type { ConnectionState } from "@melonsmasher/noli-contracts";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState, type NativeEventSubscription } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../__render__/render-checks";
import type { AppData, CacheUsage, DataStatus } from "../../data";
import { AppDataContext } from "../../data/hooks";
import { Observable } from "../../data/observable";
import { ThemeProvider } from "../../ui/theme";
import { SAMPLE_PREFERENCES } from "./__fixtures__/server";
import {
  MAC,
  renderWith,
  type SettingsData,
  settleIo,
  startSettingsData,
} from "./__fixtures__/harness";
import { MEASURE_TIMEOUT_MS, StorageScreen } from "./StorageScreen";

const mockNavigation = { navigate: jest.fn(), setOptions: jest.fn(), goBack: jest.fn() };
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual<object>("@react-navigation/native"),
  useNavigation: () => mockNavigation,
}));

const CONNECTED: ConnectionState = {
  state: "connected",
  server: { server_id: "srv-1" } as never,
  session: { method: "paired_key", session_id: "session-1" } as never,
  features: ["threads"],
};
const DRAFT = { kind: "thread", threadId: "t1", bindingId: "binding-1", childId: null } as const;
const value = (id: string) => screen.getByTestId(id);

let h: SettingsData;
beforeEach(async () => {
  jest.clearAllMocks();
  h = await startSettingsData();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await h.stop();
});

describe("Settings → Storage & cache", () => {
  it("shows the protected cache's real size and contents, and what Clear cache left", async () => {
    await h.setMachines([{ id: MAC, label: "studio", state: CONNECTED }]);
    await h.data.snapshots.put(MAC, "settings.preferences", SAMPLE_PREFERENCES);
    const draft = h.data.draft(MAC, DRAFT);
    await act(async () => {
      draft.setText("unsent words");
      await draft.addAttachment({
        name: "a.png",
        mimeType: "image/png",
        bytes: new Uint8Array(2048),
      });
    });
    // The draft is saved after its debounce.
    await h.advance(1000);
    await settleIo();

    await renderWith(h, <StorageScreen />);
    // Not the old placeholder: the cache isn't empty, and the page says so.
    expect(screen.queryByText("Nothing cached")).toBeNull();
    expect(value("storage.servers")).toHaveTextContent("1 machine");
    expect(value("storage.snapshots")).toHaveTextContent(/^1 item · [\d.,]+ (bytes|KiB)$/);
    expect(value("storage.drafts")).toHaveTextContent(/1 draft, 1 file · 2 KiB/);
    expect(value("storage.downloads")).toHaveTextContent("None");
    const usage = await h.data.cacheUsage();
    expect(usage.databaseBytes).toBeGreaterThan(0);
    expect(value("storage.database")).not.toHaveTextContent(/^0 bytes$/);
    expect(value("storage.files")).toHaveTextContent("2 KiB");
    // The footer says what isn't measured.
    expect(value("storage.size")).toHaveTextContent(/write-ahead log .* aren't counted/);

    await act(async () => {
      await h.data.clearCache({ drafts: "delete" });
    });
    await settleIo();
    expect(value("storage.snapshots")).toHaveTextContent("None");
    expect(value("storage.projectIcons")).toHaveTextContent("None");
    expect(value("storage.drafts")).toHaveTextContent("None");
    expect(value("storage.files")).toHaveTextContent("0 bytes");
  });

  it("says the size can't be read while the cache is locked, instead of calling it empty", async () => {
    const data = fakeData("locked", jest.fn());
    await renderFake(data);
    expect(value("storage.unavailable")).toHaveTextContent(/locked until this phone is unlocked/);
    expect(screen.queryByText("Nothing cached")).toBeNull();
    expect(data.cacheUsage).not.toHaveBeenCalled();
  });

  it("measures while the app is inactive behind a system alert", async () => {
    // A system alert over the page (iOS): the app is inactive, not backgrounded.
    Object.defineProperty(AppState, "currentState", { configurable: true, get: () => "inactive" });
    jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation(() => ({ remove: () => undefined }) as NativeEventSubscription);
    await h.setMachines([{ id: MAC, label: "studio", state: CONNECTED }]);
    await renderWith(h, <StorageScreen />);
    expect(screen.queryByText("Measuring…")).toBeNull();
    expect(value("storage.servers")).toHaveTextContent("1 machine");
  });

  it("says it couldn't measure when the cache doesn't answer, and measures again on Retry", async () => {
    jest.useFakeTimers();
    try {
      const usage = { ...EMPTY_USAGE, servers: 2 };
      const cacheUsage = jest
        .fn<Promise<CacheUsage>, []>()
        .mockReturnValueOnce(new Promise(() => undefined))
        .mockResolvedValueOnce(usage);
      await renderFake(fakeData("ready", cacheUsage));
      expect(value("storage.unavailable")).toHaveTextContent(/Measuring the protected cache…/);
      await act(async () => {
        jest.advanceTimersByTime(MEASURE_TIMEOUT_MS);
      });
      expect(value("storage.unavailable")).toHaveTextContent(
        /Couldn't measure: no answer from the protected cache within 10 seconds\./,
      );
      await fireEvent.press(value("storage.retry"));
      expect(cacheUsage).toHaveBeenCalledTimes(2);
      expect(value("storage.servers")).toHaveTextContent("2 machines");
      // The answer cleared the timer: the figures stay.
      await act(async () => {
        jest.advanceTimersByTime(MEASURE_TIMEOUT_MS * 2);
      });
      expect(value("storage.servers")).toHaveTextContent("2 machines");
    } finally {
      jest.useRealTimers();
    }
  });

  it("shows why a measurement failed, with Retry", async () => {
    await renderFake(
      fakeData("ready", jest.fn().mockRejectedValue(new Error("The local store isn't open."))),
    );
    expect(value("storage.unavailable")).toHaveTextContent(
      /Couldn't measure: The local store isn't open\./,
    );
    expect(value("storage.retry")).toBeOnTheScreen();
  });
});

const EMPTY_USAGE: CacheUsage = {
  databaseBytes: 4096,
  servers: 0,
  threads: { count: 0, bytes: 0 },
  listedThreads: 0,
  snapshots: { count: 0, bytes: 0 },
  projectIcons: { count: 0, bytes: 0 },
  downloads: { count: 0, bytes: 0 },
  draftFiles: { count: 0, bytes: 0 },
  drafts: 0,
};

const IMMEDIATE = {
  now: () => 0,
  setTimeout: () => 0,
  clearTimeout: () => undefined,
  frame: (callback: () => void) => callback(),
};

/** AppData as far as the Storage page reads it. */
function fakeData(
  state: DataStatus["state"],
  cacheUsage: () => Promise<CacheUsage>,
): AppData & { readonly cacheUsage: jest.Mock } {
  return {
    status: new Observable<DataStatus>({ state, discarded: null, error: null }, IMMEDIATE),
    cacheCleared: new Observable(0, IMMEDIATE),
    cacheUsage,
  } as unknown as AppData & { readonly cacheUsage: jest.Mock };
}

async function renderFake(data: AppData) {
  await render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance="light">
        <AppDataContext.Provider value={data}>
          <StorageScreen />
        </AppDataContext.Provider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
}
