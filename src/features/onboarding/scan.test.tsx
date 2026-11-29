import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../__render__/render-checks";
import { ThemeProvider } from "../../ui/theme";
import { fakePort, type FakePort, pairing, SERVER_A, SERVER_B } from "./__fixtures__/fake-port";
import { OnboardingScreen } from "./OnboardingScreen";
import { VIEWFINDER_LABEL } from "./PairingCodeScanner";
import { MeshPortProvider } from "./port";

const mockNavigation = { goBack: jest.fn(), dispatch: jest.fn(), navigate: jest.fn() };
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual<object>("@react-navigation/native"),
  useNavigation: () => mockNavigation,
}));

const mockHaptic = jest.fn();
jest.mock("../../ui/haptics", () => ({
  ...jest.requireActual<object>("../../ui/haptics"),
  playHaptic: (moment: string) => mockHaptic(moment),
}));

const online = { enabled: true, state: "online" as const };
const peer = (instance_id: string, name: string, peer_id: string) => ({
  peer_id,
  instance_id,
  name,
  online: true,
  paired: false,
});
/** The pairing code for `instance_id`, as a desktop or `noli-server mesh hint` makes it. */
const code = (instance_id: string, name = "studio", overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    noli_pairing_hint: 1,
    instance_id,
    name,
    expires_ms: Date.now() + 9 * 60_000,
    ...overrides,
  });

async function onboarding(fake: FakePort) {
  await render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance="light">
        <MeshPortProvider value={fake.port}>
          <OnboardingScreen />
        </MeshPortProvider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
}

/** Opens the scanner and enters `text` through the text fallback. */
async function enterCode(text: string) {
  await fireEvent.press(await screen.findByTestId("picker.scan"));
  await fireEvent.press(await screen.findByTestId("scanner.enter"));
  await fireEvent.changeText(screen.getByTestId("scanner.text"), text);
  await fireEvent.press(screen.getByTestId("scanner.useText"));
}

const short = (id: string) => id.slice(0, 12);
const discoveries = (fake: FakePort) => fake.calls.filter((call) => call === "discover").length;

beforeEach(() => {
  jest.clearAllMocks();
});

describe("pairing code: the camera", () => {
  it("is asked for only when Scan is tapped, then shows a labelled viewfinder", async () => {
    const fake = fakePort({ ...online, peers: [peer(SERVER_A, "studio", "n1")] });
    await onboarding(fake);
    await screen.findByTestId(`picker.pair.${short(SERVER_A)}`);
    expect(fake.calls).not.toContain("requestCameraAccess");
    await fireEvent.press(screen.getByTestId("picker.scan"));
    expect(fake.calls).toContain("requestCameraAccess");
    expect(await screen.findByLabelText(VIEWFINDER_LABEL)).toBeOnTheScreen();
    expect(screen.getByTestId("scanner.enter")).toBeOnTheScreen();
  });

  it("explains a refused camera, offers Settings when only Settings can help, and keeps the text fallback", async () => {
    const fake = fakePort({ ...online, peers: [peer(SERVER_A, "studio", "n1")] });
    fake.camera = "blocked";
    await onboarding(fake);
    await fireEvent.press(await screen.findByTestId("picker.scan"));
    expect(await screen.findByTestId("scanner.noCamera")).toHaveTextContent(/Allow it in Settings/);
    expect(screen.getByTestId("scanner.settings")).toBeOnTheScreen();
    expect(screen.queryByLabelText(VIEWFINDER_LABEL)).toBeNull();
    await fireEvent.press(screen.getByTestId("scanner.enter"));
    expect(screen.getByLabelText("Pairing code text")).toBeOnTheScreen();
  });
});

describe("pairing code: preselection", () => {
  it("only preselects the machine the code's key names: no pairing until the user taps Pair", async () => {
    const fake = fakePort({
      ...online,
      peers: [peer(SERVER_B, "rack", "n2"), peer(SERVER_A, "studio", "n1")],
    });
    await onboarding(fake);
    await screen.findByTestId(`picker.pair.${short(SERVER_A)}`);
    await enterCode(code(SERVER_A));
    const selected = screen.getByTestId(`picker.peer.${short(SERVER_A)}.selected`);
    expect(selected).toHaveTextContent(
      /Picked by the pairing code\. Tap Pair, then compare the emoji/,
    );
    expect(screen.queryByTestId(`picker.peer.${short(SERVER_B)}.selected`)).toBeNull();
    expect(mockHaptic).toHaveBeenCalledWith("selection");
    expect(fake.calls.some((call) => call.startsWith("pair"))).toBe(false);
    // Listed first.
    const rows = screen.getAllByTestId(/^picker\.peer\./).map((row) => row.props.testID as string);
    expect(rows[0]).toBe(`picker.peer.${short(SERVER_A)}.selected`);

    await fireEvent.press(screen.getByTestId(`picker.pair.${short(SERVER_A)}`));
    expect(fake.calls).toContain("pairStart n1");
  });

  it("drops the selection once this phone asks that machine to pair, which still needs the emoji comparison", async () => {
    const fake = fakePort({ ...online, peers: [peer(SERVER_A, "studio", "n1")] });
    await onboarding(fake);
    await screen.findByTestId(`picker.pair.${short(SERVER_A)}`);
    await enterCode(code(SERVER_A));
    expect(screen.getByTestId(`picker.peer.${short(SERVER_A)}.selected`)).toBeOnTheScreen();
    await act(async () => {
      fake.setStatus({ ...online, peers: [peer(SERVER_A, "studio", "n1")], pairings: [pairing()] });
    });
    expect(await screen.findByTestId("pair.emoji")).toBeOnTheScreen();
    expect(screen.getByTestId("pair.confirm")).toBeDisabled();
    expect(screen.queryByTestId(`picker.peer.${short(SERVER_A)}.selected`)).toBeNull();
  });

  it("refuses a mismatched fingerprint: a machine with the code's name but another key is never selected", async () => {
    const fake = fakePort({ ...online, peers: [peer(SERVER_B, "studio", "n2")] });
    await onboarding(fake);
    await screen.findByTestId(`picker.pair.${short(SERVER_B)}`);
    await enterCode(code(SERVER_A, "studio"));
    expect(await screen.findByTestId("picker.code")).toHaveTextContent(
      /This code doesn't match the studio on your mesh/,
    );
    expect(screen.queryByTestId(`picker.peer.${short(SERVER_B)}.selected`)).toBeNull();
    expect(mockHaptic).toHaveBeenCalledWith("qrInvalid");
    expect(fake.calls.some((call) => call.startsWith("pair"))).toBe(false);
  });

  it("looks once more for a machine discovery hasn't found, then says it isn't on the mesh", async () => {
    const fake = fakePort({ ...online, peers: [peer(SERVER_B, "rack", "n2")] });
    await onboarding(fake);
    await screen.findByTestId(`picker.pair.${short(SERVER_B)}`);
    const before = discoveries(fake);
    await enterCode(code(SERVER_A, "studio"));
    expect(await screen.findByText("studio wasn't found on your mesh")).toBeOnTheScreen();
    expect(discoveries(fake)).toBe(before + 1);
    expect(mockHaptic).toHaveBeenCalledWith("qrInvalid");
    expect(fake.calls.some((call) => call.startsWith("pair"))).toBe(false);
  });

  it("selects a machine the extra look finds", async () => {
    const fake = fakePort({ ...online, peers: [] });
    await onboarding(fake);
    await screen.findByTestId("picker.empty");
    fake.onNext("discover", { ...online, peers: [peer(SERVER_A, "studio", "n1")] });
    await enterCode(code(SERVER_A));
    expect(await screen.findByTestId(`picker.peer.${short(SERVER_A)}.selected`)).toBeOnTheScreen();
    expect(fake.calls.some((call) => call.startsWith("pair"))).toBe(false);
  });
});

describe("pairing code: refusals", () => {
  it.each([
    [
      "an oversized payload",
      JSON.stringify({ noli_pairing_hint: 1, name: "x".repeat(600) }),
      "That isn't a Noli pairing code",
    ],
    [
      "an unknown version",
      code(SERVER_A, "studio", { noli_pairing_hint: 2 }),
      "This pairing code is from a newer Noli",
    ],
    ["a malformed code", code(SERVER_A, " studio"), "That isn't a Noli pairing code"],
    [
      "an expired code",
      code(SERVER_A, "studio", { expires_ms: Date.now() - 1 }),
      "This pairing code has expired",
    ],
  ])(
    "refuses %s with an error haptic and a plain reason, selecting nothing",
    async (_label, text, title) => {
      const fake = fakePort({ ...online, peers: [peer(SERVER_A, "studio", "n1")] });
      await onboarding(fake);
      await screen.findByTestId(`picker.pair.${short(SERVER_A)}`);
      const before = discoveries(fake);
      await enterCode(text);
      expect(screen.getByTestId("picker.code")).toHaveTextContent(new RegExp(title));
      expect(mockHaptic).toHaveBeenCalledWith("qrInvalid");
      expect(screen.queryByTestId(`picker.peer.${short(SERVER_A)}.selected`)).toBeNull();
      expect(discoveries(fake)).toBe(before);
      expect(fake.calls.some((call) => call.startsWith("pair"))).toBe(false);
    },
  );
});

describe("pairing code: review fixes", () => {
  it("waits for a probe already running, then looks once more for the code's machine", async () => {
    const fake = fakePort({ ...online, peers: [peer(SERVER_B, "rack", "n2")] });
    const release = fake.hold("discover");
    await onboarding(fake);
    expect(screen.getByTestId("picker.searching")).toBeOnTheScreen();
    await enterCode(code(SERVER_A, "studio"));
    expect(screen.getByTestId("picker.code")).toHaveTextContent(/Looking for studio/);
    expect(discoveries(fake)).toBe(1);
    // The machine's server starts while the first probe is still out.
    fake.onNext("discover", {
      ...online,
      peers: [peer(SERVER_B, "rack", "n2"), peer(SERVER_A, "studio", "n1")],
    });
    await act(async () => release());
    expect(await screen.findByTestId(`picker.peer.${short(SERVER_A)}.selected`)).toBeOnTheScreen();
    expect(discoveries(fake)).toBe(2);
    expect(fake.calls.some((call) => call.startsWith("pair"))).toBe(false);
  });

  it.each(["expired", "error", "rejected"])(
    "isn't used up by an earlier %s attempt with that machine",
    async (state) => {
      const earlier = [
        pairing({
          state,
          expires_ms: Date.now() - 1_000,
          error: state === "error" ? "refused" : null,
        }),
      ];
      const fake = fakePort({
        ...online,
        peers: [peer(SERVER_A, "studio", "n1")],
        pairings: earlier,
      });
      await onboarding(fake);
      await screen.findByTestId(`picker.pair.${short(SERVER_A)}`);
      await enterCode(code(SERVER_A));
      expect(screen.getByTestId(`picker.peer.${short(SERVER_A)}.selected`)).toBeOnTheScreen();
      // A request started after the scan does use it up.
      await act(async () => {
        fake.setStatus({
          ...online,
          peers: [peer(SERVER_A, "studio", "n1")],
          pairings: [...earlier, pairing({ request_id: "n".repeat(32) })],
        });
      });
      expect(screen.queryByTestId(`picker.peer.${short(SERVER_A)}.selected`)).toBeNull();
    },
  );
});
