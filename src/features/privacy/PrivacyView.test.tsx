import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert, type AlertButton } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ThemeProvider } from "../../ui/theme";
import { PrivacyView, type PrivacyViewProps } from "./PrivacyView";

jest.mock("../../../modules/noli-vault", () => ({ noliVault: jest.fn() }));

const METRICS = {
  frame: { x: 0, y: 0, width: 402, height: 874 },
  insets: { top: 59, left: 0, right: 0, bottom: 34 },
};

async function renderView(overrides: Partial<PrivacyViewProps> = {}) {
  const props: PrivacyViewProps = {
    platform: "ios",
    cache: { state: "ready", discarded: null },
    clearCache: jest.fn(async () => ({ filesLeft: 0, refreshError: null })),
    openMachines: jest.fn(),
    openSystemSettings: jest.fn(),
    ...overrides,
  };
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <ThemeProvider appearance="light">
        <PrivacyView {...props} />
      </ThemeProvider>
    </SafeAreaProvider>,
  );
  return props;
}

/** Presses the Alert button labelled `text` when the screen asks. */
function answerAlert(text: string) {
  jest.spyOn(Alert, "alert").mockImplementationOnce((_title, _message, buttons?: AlertButton[]) => {
    buttons?.find((button) => button.text === text)?.onPress?.();
  });
}

afterEach(() => jest.restoreAllMocks());

describe("PrivacyView", () => {
  it("explains a locked cache, offers no clearing, and says nothing was erased", async () => {
    const props = await renderView({ cache: { state: "locked", discarded: null } });
    expect(screen.getByTestId("privacy.cache.locked")).toBeTruthy();
    expect(screen.getByText(/Nothing was erased/)).toBeTruthy();
    fireEvent.press(screen.getByTestId("privacy.clearCache"));
    expect(props.clearCache).not.toHaveBeenCalled();
  });

  it("says an unavailable keystore keeps the cache closed", async () => {
    await renderView({ cache: { state: "unavailable", discarded: null } });
    expect(screen.getByText(/keeps the cache closed rather than open it unprotected/)).toBeTruthy();
  });

  it.each(["key_missing", "undecryptable"] as const)(
    "tells the user a %s cache was erased and remote threads were not",
    async (discarded) => {
      await renderView({ cache: { state: "ready", discarded } });
      expect(screen.getByTestId(`privacy.cache.discarded.${discarded}`)).toBeTruthy();
      expect(screen.getByText(/Threads on your machines are untouched/)).toBeTruthy();
    },
  );

  it("shows no banner for a healthy cache", async () => {
    await renderView();
    expect(screen.queryByTestId("privacy.cache.locked")).toBeNull();
    expect(screen.queryByText("Started with an empty cache")).toBeNull();
  });

  it("clears the cache keeping drafts and reports exactly that", async () => {
    const props = await renderView();
    answerAlert("Clear, keep drafts");
    await act(async () => fireEvent.press(screen.getByTestId("privacy.clearCache")));
    expect(props.clearCache).toHaveBeenCalledWith("keep");
    expect(screen.getByText("Cleared the cache on this phone")).toBeTruthy();
    expect(screen.getByText("Cached threads and their records of attachment files")).toBeTruthy();
    expect(screen.getByText("The attachment files themselves")).toBeTruthy();
    expect(screen.getByText("Unsent drafts on this phone")).toBeTruthy();
    expect(screen.getByText("Threads, history and settings on your machines")).toBeTruthy();
  });

  it("reports a failed clear without claiming anything was erased", async () => {
    await renderView({ clearCache: jest.fn(async () => Promise.reject(new Error("disk full"))) });
    answerAlert("Clear with drafts");
    await act(async () => fireEvent.press(screen.getByTestId("privacy.clearCache")));
    expect(screen.getByText("The cache was not cleared")).toBeTruthy();
    expect(screen.queryByTestId("privacy.outcome.erased")).toBeNull();
    expect(screen.getByText("Clearing did not start, so nothing was removed.")).toBeTruthy();
  });

  it("shows files left behind as a partial clear", async () => {
    await renderView({ clearCache: jest.fn(async () => ({ filesLeft: 1, refreshError: null })) });
    answerAlert("Clear, keep drafts");
    await act(async () => fireEvent.press(screen.getByTestId("privacy.clearCache")));
    expect(screen.getByText("Cleared the cache, with problems")).toBeTruthy();
    expect(screen.queryByText("The attachment files themselves")).toBeNull();
    expect(screen.getByText(/1 attachment file could not be deleted yet/)).toBeTruthy();
  });

  it("does nothing when the confirmation is cancelled", async () => {
    const props = await renderView();
    answerAlert("Cancel");
    await act(async () => fireEvent.press(screen.getByTestId("privacy.clearCache")));
    expect(props.clearCache).not.toHaveBeenCalled();
    expect(screen.queryByTestId("privacy.outcome.title")).toBeNull();
  });

  it("discloses what Tailscale still sees and that client logs are not uploaded", async () => {
    await renderView({ platform: "android" });
    expect(screen.getByText(/controlplane\.tailscale\.com/)).toBeTruthy();
    expect(screen.getByText(/DERP relays/)).toBeTruthy();
    expect(screen.getByTestId("privacy.tailscale.logs")).toHaveTextContent("Not uploaded");
    expect(screen.getAllByText(/Android Keystore/).length).toBeGreaterThan(0);
  });

  it("sends forget and reset to Machines and permissions to Settings", async () => {
    const props = await renderView();
    fireEvent.press(screen.getByTestId("privacy.machines"));
    fireEvent.press(screen.getByTestId("privacy.openSettings"));
    expect(props.openMachines).toHaveBeenCalled();
    expect(props.openSystemSettings).toHaveBeenCalled();
  });
});
