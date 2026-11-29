import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Alert, type AlertButton } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../__render__/render-checks";
import { ThemeProvider } from "../../ui/theme";
import {
  fakePort,
  type FakePort,
  pairing,
  PHONE,
  REQUEST,
  SERVER_A,
  SERVER_B,
} from "./__fixtures__/fake-port";
import { needsRecovery } from "./FirstRunGate";
import { MeshNodeSection } from "./MeshSections";
import { OnboardingScreen } from "./OnboardingScreen";
import { MeshPortProvider } from "./port";
import { MeshError } from "../../../modules/noli-runtime";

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

const AUTH = "https://login.tailscale.com/a/0123abcd";

function Wrap({ fake, children }: { fake: FakePort; children: ReactNode }) {
  return (
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance="light">
        <MeshPortProvider value={fake.port}>{children}</MeshPortProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

async function onboarding(fake: FakePort) {
  await render(
    <Wrap fake={fake}>
      <OnboardingScreen />
    </Wrap>,
  );
}

/** Answers the next Alert with its destructive (or, failing that, last) button. */
function confirmAlerts() {
  return jest
    .spyOn(Alert, "alert")
    .mockImplementation((_title, _message, buttons?: AlertButton[]) => {
      const button = buttons?.find((b) => b.style === "destructive") ?? buttons?.at(-1);
      button?.onPress?.();
    });
}

const peer = (instance_id: string, name: string, peer_id: string) => ({
  peer_id,
  instance_id,
  name,
  online: true,
  paired: false,
});

beforeEach(() => {
  jest.clearAllMocks();
});

describe("onboarding: enrolment", () => {
  it("joins the mesh from the first step", async () => {
    const fake = fakePort();
    await onboarding(fake);
    expect(screen.getByTestId("node.stage.off")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("node.join"));
    expect(fake.calls).toContain("enable");
  });

  it("waits for Tailscale's link, then opens it in the system browser", async () => {
    const fake = fakePort({ enabled: true, state: "needs_login" });
    await onboarding(fake);
    expect(screen.getByTestId("node.stage.signIn")).toBeOnTheScreen();
    expect(screen.queryByTestId("node.signIn")).toBeNull();
    await fireEvent.press(screen.getByTestId("node.newLink"));
    expect(fake.calls).toContain("login");

    await act(async () => fake.setStatus({ enabled: true, state: "needs_login", auth_url: AUTH }));
    expect(screen.getByText(/login\.tailscale\.com/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("node.signIn"));
    expect(fake.calls).toContain(`openSignIn ${AUTH}`);
  });

  it("reconciles to wherever sign-in got while the browser was open", async () => {
    // No callback: whatever the status stream says on return is the stage.
    for (const [state, testID] of [
      ["needs_approval", "node.stage.approval"],
      ["needs_login", "node.stage.signIn"],
    ] as const) {
      const fake = fakePort({ enabled: true, state: "needs_login", auth_url: AUTH });
      await onboarding(fake);
      await fireEvent.press(screen.getByTestId("node.signIn"));
      await act(async () => fake.setStatus({ enabled: true, state }));
      expect(screen.getByTestId(testID)).toBeOnTheScreen();
    }
  });

  it("shows tailnet approval as its own step, separate from Noli pairing", async () => {
    const fake = fakePort({ enabled: true, state: "needs_approval" });
    await onboarding(fake);
    expect(screen.getByText("Waiting for tailnet approval")).toBeOnTheScreen();
    expect(screen.getByText(new RegExp(`find ${PHONE} and approve it`))).toBeOnTheScreen();
    expect(screen.getByTestId("onboarding.step.2.done")).toBeOnTheScreen();
  });

  it("explains a missing network instead of a stalled sign-in", async () => {
    const fake = fakePort({ enabled: true, state: "starting" });
    fake.network = "unavailable";
    await onboarding(fake);
    expect(await screen.findByTestId("node.stage.networkUnavailable")).toBeOnTheScreen();
  });

  it("restarts the node after a policy refusal, showing Mesh Core's reason verbatim", async () => {
    const reason = "tailnet requires network flow logs";
    const fake = fakePort({ enabled: true, state: "policy_requires_logs", error: reason });
    await onboarding(fake);
    expect(screen.getByText("Your tailnet requires flow logs")).toBeOnTheScreen();
    expect(screen.getByTestId("node.raw")).toHaveTextContent(reason);
    await fireEvent.press(screen.getByTestId("node.retry"));
    expect(fake.calls).toEqual(expect.arrayContaining(["disconnect", "enable"]));
    expect(fake.calls.indexOf("disconnect")).toBeLessThan(fake.calls.indexOf("enable"));
  });

  it("describes a failed command with the runtime's code", async () => {
    const fake = fakePort();
    fake.failNext("enable", "state", "network not reported");
    await onboarding(fake);
    await fireEvent.press(screen.getByTestId("node.join"));
    expect(await screen.findByText("Couldn't join Noli Mesh")).toBeOnTheScreen();
    expect(screen.getByTestId("onboarding.failure.raw")).toHaveTextContent(
      "state: network not reported",
    );
  });
});

describe("onboarding: start failures and state resets", () => {
  it("asks to unlock on a locked keychain and retries start", async () => {
    const fake = fakePort(null);
    fake.failNext("start", "key_locked", "keystore locked");
    await onboarding(fake);
    expect(await screen.findByText("Unlock this phone")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("node.retryStart"));
    expect(fake.calls.filter((call) => call === "start")).toHaveLength(2);
  });

  it("keeps a failed start with its retry while the node streams status, until a start succeeds", async () => {
    const fake = fakePort({ enabled: true, state: "online" });
    fake.failNext(
      "start",
      "client_error",
      '{"class":"internal","code":"client.runtime","message":"x"}',
    );
    await onboarding(fake);
    expect(await screen.findByTestId("node.stage.startFailed")).toBeOnTheScreen();
    await act(async () => fake.setStatus({ enabled: true, state: "online" }));
    expect(screen.getByTestId("node.stage.startFailed")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("node.retryStart"));
    expect(await screen.findByTestId("picker")).toBeOnTheScreen();
    expect(screen.queryByTestId("node.stage.startFailed")).toBeNull();
  });

  it("discards unreadable state only after confirmation, then starts again", async () => {
    const alert = confirmAlerts();
    const fake = fakePort(null);
    fake.failNext("start", "state_unreadable", "authentication failed");
    await onboarding(fake);
    expect(await screen.findByText("Saved state can't be read")).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("node.discard"));
    expect(alert).toHaveBeenCalledWith(
      "Discard saved state?",
      expect.any(String),
      expect.any(Array),
    );
    expect(fake.calls).toEqual(["start", "discardProtectedState", "start"]);
  });

  it("offers nothing to press when the library doesn't match the app", async () => {
    const fake = fakePort(null);
    fake.failNext("start", "abi_mismatch", "abi 2 linked");
    await onboarding(fake);
    expect(await screen.findByText("This build can't run Noli Mesh")).toBeOnTheScreen();
    expect(screen.queryByTestId("node.retryStart")).toBeNull();
  });

  it("tells the user about a new identity until they acknowledge it", async () => {
    const fake = fakePort({ state_reset: "protected_key_missing" });
    await onboarding(fake);
    expect(screen.getByText(/protection key was gone/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("mesh.stateReset"));
    expect(fake.calls).toContain("acknowledgeStateReset");
  });
});

describe("onboarding: discovery and pairing", () => {
  const online = { enabled: true, state: "online" as const };

  it("looks for machines once when the list opens, and says how to fix an empty result", async () => {
    const fake = fakePort(online);
    await onboarding(fake);
    expect(fake.calls.filter((call) => call === "discover")).toHaveLength(1);
    expect(await screen.findByTestId("picker.empty")).toBeOnTheScreen();
    expect(screen.getByText(/only while its Noli app or server is running/)).toBeOnTheScreen();
    expect(screen.getByText(/TCP 7443/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId("picker.discover"));
    expect(fake.calls.filter((call) => call === "discover")).toHaveLength(2);
  });

  it("pairs a discovered machine by its tailnet node, never by name", async () => {
    const fake = fakePort({ ...online, peers: [peer(SERVER_A, "studio", "n1")] });
    await onboarding(fake);
    await fireEvent.press(await screen.findByTestId(`picker.pair.${SERVER_A.slice(0, 12)}`));
    expect(fake.calls).toContain("pairStart n1");
  });

  it("shows the emoji, countdown and approval steps while the machine hasn't approved", async () => {
    const fake = fakePort({ ...online, pairings: [pairing()] });
    await onboarding(fake);
    expect(screen.getByTestId("pair.emoji")).toHaveProp(
      "accessibilityLabel",
      "Comparison emoji, in order: Flower, Guitar, Gift, Cake, Horse, Clock, Paperclip, Scissors, Mushroom, Hourglass, Panda",
    );
    expect(screen.queryByTestId("pair.code")).toBeNull();
    expect(screen.getByTestId("pair.countdown")).toHaveTextContent(/Expires in [12]:\d\d/);
    expect(screen.getByTestId("pair.instance")).toHaveTextContent(SERVER_A);
    expect(screen.getByTestId("pair.instructions")).toHaveTextContent(
      new RegExp(`^On studio, open Noli → Settings → Connection and approve ${PHONE}\\.`),
    );
    expect(screen.getByTestId("pair.instructions")).toHaveTextContent(/noli-server mesh approve/);
    expect(screen.getByTestId("pair.request")).toHaveTextContent(REQUEST);
    expect(screen.getByTestId("pair.authority")).toHaveTextContent(/full control of studio/);
    // Confirming before the server approved is impossible from here.
    expect(screen.getByTestId("pair.compared")).toBeDisabled();
    expect(screen.getByTestId("pair.confirm")).toBeDisabled();
  });

  it("confirms only after the server approved and the user compared", async () => {
    const fake = fakePort({ ...online, pairings: [pairing({ state: "approved" })] });
    await onboarding(fake);
    expect(screen.getByTestId("pair.confirm")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("pair.compared"));
    expect(screen.getByTestId("pair.confirm")).toBeEnabled();
    await fireEvent.press(screen.getByTestId("pair.confirm"));
    expect(fake.calls).toContain(`pairConfirm ${REQUEST}`);
  });

  it("explains a confirm the core refuses because the server never approved", async () => {
    const fake = fakePort({ ...online, pairings: [pairing({ state: "approved" })] });
    fake.failNext("pairConfirm", "state", "pairing is not approved");
    await onboarding(fake);
    await fireEvent.press(screen.getByTestId("pair.compared"));
    await fireEvent.press(screen.getByTestId("pair.confirm"));
    expect(await screen.findByText(/hasn't approved this pairing/)).toBeOnTheScreen();
  });

  it("words the check for the view and asks again after switching to the code", async () => {
    const fake = fakePort({ ...online, pairings: [pairing({ state: "approved" })] });
    await onboarding(fake);
    expect(screen.getByTestId("pair.compared")).toHaveProp(
      "accessibilityLabel",
      "I compared the emoji on both devices and they match, in the same order.",
    );
    await fireEvent.press(screen.getByTestId("pair.compared"));
    expect(screen.getByTestId("pair.confirm")).toBeEnabled();
    await fireEvent.press(screen.getByTestId("pair.view"));
    expect(screen.getByTestId("pair.code")).toHaveTextContent("3f9a-1c0e-7b2d-4a68");
    expect(screen.queryByTestId("pair.emoji")).toBeNull();
    expect(screen.getByTestId("pair.view")).toHaveTextContent("Compare emoji instead");
    expect(screen.getByTestId("pair.compared")).toHaveProp(
      "accessibilityLabel",
      "I compared this code on both devices and they match.",
    );
    expect(screen.getByTestId("pair.instructions")).toHaveTextContent(/code there matches/);
    // The earlier check vouched for the emoji, not the code.
    expect(screen.getByTestId("pair.confirm")).toBeDisabled();
  });

  it("fails closed on a malformed code: an alert and no way to confirm", async () => {
    const fake = fakePort({
      ...online,
      pairings: [pairing({ state: "approved", code: "3f9a1c0e7b2d4a68" })],
    });
    await onboarding(fake);
    expect(screen.getByTestId("pair.malformed")).toHaveTextContent(/malformed/);
    expect(screen.queryByTestId("pair.emoji")).toBeNull();
    expect(screen.queryByTestId("pair.code")).toBeNull();
    expect(screen.queryByTestId("pair.compared")).toBeNull();
    expect(screen.queryByTestId("pair.confirm")).toBeNull();
    expect(screen.getByTestId("pair.cancel")).toBeEnabled();
  });

  it("cancels as this phone's reject", async () => {
    const fake = fakePort({ ...online, pairings: [pairing()] });
    await onboarding(fake);
    await fireEvent.press(screen.getByTestId("pair.cancel"));
    expect(fake.calls).toContain(`pairCancel ${REQUEST}`);
  });

  it("ends an expired window, a server reject and a cancel with distinct copy and a retry", async () => {
    const fake = fakePort({ ...online, pairings: [pairing({ state: "expired" })] });
    await onboarding(fake);
    expect(screen.getByTestId("pair.outcome")).toHaveTextContent(/2-minute window ended/);
    await fireEvent.press(screen.getByTestId("pair.retry"));
    expect(fake.calls).toContain("pairStart n1");

    await act(async () =>
      fake.setStatus({
        ...online,
        pairings: [
          pairing({
            request_id: "s".repeat(32),
            state: "error",
            error: "pairing closed before completion",
          }),
        ],
      }),
    );
    expect(screen.getByTestId("pair.outcome")).toHaveTextContent(/studio rejected the pairing/);
    expect(screen.getByTestId("pair.reason")).toHaveTextContent("pairing closed before completion");

    await act(async () =>
      fake.setStatus({
        ...online,
        pairings: [pairing({ request_id: "t".repeat(32), state: "rejected" })],
      }),
    );
    expect(screen.getByTestId("pair.outcome")).toHaveTextContent(
      /^You cancelled it on this phone\. Nothing was granted\.$/,
    );
  });

  it("after one pairing, offers the remaining machines one at a time, then the inbox", async () => {
    const fake = fakePort({
      ...online,
      servers: [{ instance_id: SERVER_A, peer_id: "n1", name: "studio" }],
      peers: [{ ...peer(SERVER_A, "studio", "n1"), paired: true }, peer(SERVER_B, "laptop", "n2")],
      pairings: [pairing({ state: "complete" })],
    });
    fake.setMachines({
      revision: "1",
      machines: [
        {
          id: SERVER_A,
          label: "studio",
          connection: {
            state: "connected",
            method: "paired_key",
            serverId: "s1",
            sessionId: "session-1",
            features: [],
          },
        },
      ],
    });
    await onboarding(fake);
    expect(screen.getByText("Paired with studio")).toBeOnTheScreen();
    expect(screen.getByText("Pair another machine")).toBeOnTheScreen();
    expect(screen.getByTestId(`picker.pair.${SERVER_B.slice(0, 12)}`)).toBeEnabled();
    expect(screen.getByTestId(`picker.paired.${SERVER_A.slice(0, 12)}`)).toHaveTextContent(
      /Connected/,
    );
    await fireEvent.press(screen.getByTestId("onboarding.done"));
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "POP_TO",
        payload: expect.objectContaining({ name: "Home" }),
      }),
    );
  });

  it("plays the pairing haptics on the transition out of an active pairing only", async () => {
    const fake = fakePort({ ...online, pairings: [pairing({ state: "complete" })] });
    await onboarding(fake);
    expect(mockHaptic).not.toHaveBeenCalled();
    await act(async () =>
      fake.setStatus({ ...online, pairings: [pairing({ request_id: "u".repeat(32) })] }),
    );
    await act(async () =>
      fake.setStatus({
        ...online,
        pairings: [pairing({ request_id: "u".repeat(32), state: "complete" })],
      }),
    );
    expect(mockHaptic).toHaveBeenCalledWith("pairingSucceeded");
    await act(async () =>
      fake.setStatus({ ...online, pairings: [pairing({ request_id: "v".repeat(32) })] }),
    );
    await act(async () =>
      fake.setStatus({
        ...online,
        pairings: [pairing({ request_id: "v".repeat(32), state: "expired" })],
      }),
    );
    expect(mockHaptic).toHaveBeenLastCalledWith("pairingFailed");
    expect(mockHaptic).toHaveBeenCalledTimes(2);
  });

  it("holds other pairings while one is in progress", async () => {
    const fake = fakePort({
      ...online,
      peers: [peer(SERVER_B, "laptop", "n2")],
      pairings: [pairing()],
    });
    await onboarding(fake);
    expect(screen.getByTestId(`picker.pair.${SERVER_B.slice(0, 12)}`)).toBeDisabled();
  });

  it("warns, verbatim and with a fix, when tailnet devices lack IPv4", async () => {
    const warning =
      "3 tailnet devices have no IPv4 address; Noli Mesh needs Tailscale IPv4 enabled";
    const fake = fakePort({ ...online, error: warning });
    await onboarding(fake);
    expect(screen.getByTestId("mesh.ipv4")).toBeOnTheScreen();
  });
});

// The Machines screen's forget and reset run in src/features/settings/machines.test.tsx.
describe("Machines: node", () => {
  it("keeps Mesh Core's status error verbatim while online", async () => {
    const message =
      "3 tailnet devices have no IPv4 address; Noli Mesh needs Tailscale IPv4 enabled";
    const fake = fakePort({ enabled: true, state: "online", error: message });
    const command = { busy: null, problem: null, run: jest.fn(), clear: jest.fn() };
    await render(
      <Wrap fake={fake}>
        <MeshNodeSection
          port={fake.port}
          snapshot={fake.port.latestStatus()}
          stage={{ kind: "online", warning: message }}
          command={command}
        />
      </Wrap>,
    );
    expect(screen.getByTestId("mesh.state")).toHaveTextContent("online");
    expect(screen.getByText(message)).toBeOnTheScreen();
  });
});

describe("needsRecovery", () => {
  it("presents onboarding for start failures and state resets, never for a plain first launch", () => {
    expect(needsRecovery(null, null)).toBe(false);
    expect(needsRecovery(null, new MeshError("key_locked", "x"))).toBe(true);
    expect(needsRecovery(null, new MeshError("cancelled", "reload"))).toBe(false);
    const fresh = fakePort();
    expect(needsRecovery(fresh.port.latestStatus(), null)).toBe(false);
    const reset = fakePort({ state_reset: "protected_key_without_state" });
    expect(needsRecovery(reset.port.latestStatus(), null)).toBe(true);
  });
});
