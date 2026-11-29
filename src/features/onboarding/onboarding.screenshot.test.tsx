import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { act, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import type { NodeStatus } from "../../../modules/noli-runtime";
import {
  contrastFailures,
  DEVICE,
  SAFE_AREA_METRICS,
  setDevice,
  stable,
} from "../../__render__/render-checks";
import {
  BUNDLED_THEME,
  mobileColorsFor,
  ThemeProvider,
  useTheme,
  variantFor,
} from "../../ui/theme";
import { fakePort, pairing, SERVER_A, SERVER_B } from "./__fixtures__/fake-port";
import { type RecoveryActions, RecoverySection } from "./MeshSections";
import { OnboardingScreen } from "./OnboardingScreen";
import { forgetOutcome, resetOutcome } from "./outcomes";
import { MeshPortProvider } from "./port";
import { RecoveryOutcomeCard } from "./RecoveryOutcomeCard";
import { MeshError } from "../../../modules/noli-runtime";

jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual<object>("@react-navigation/native"),
  useNavigation: () => ({ goBack: () => undefined, dispatch: () => undefined }),
}));

/** Recovery with nothing in flight: rendering never forgets or resets. */
const IDLE: RecoveryActions = {
  busy: false,
  outcome: null,
  forget: () => undefined,
  reset: () => undefined,
  dismiss: () => undefined,
};

const NOW = Date.parse("2026-10-18T12:00:00Z");
const AUTH = "https://login.tailscale.com/a/0123abcd";
const ONLINE = { enabled: true, state: "online" as const };
const STUDIO = { instance_id: SERVER_A, peer_id: "n1", name: "studio" };
const peer = (instance_id: string, name: string, peer_id: string, paired = false) => ({
  peer_id,
  instance_id,
  name,
  online: true,
  paired,
});
const atNow = (overrides: Parameters<typeof pairing>[0]) =>
  pairing({ expires_ms: NOW + 95_000, ...overrides });

/** Every first-run stage the user can meet, as the runtime reports it. */
const STAGES: Record<string, { status: Partial<NodeStatus> | null; startError?: MeshError }> = {
  off: { status: {} },
  starting: { status: { enabled: true, state: "starting" } },
  signInWaiting: { status: { enabled: true, state: "needs_login" } },
  signIn: { status: { enabled: true, state: "needs_login", auth_url: AUTH } },
  approval: { status: { enabled: true, state: "needs_approval" } },
  policy: {
    status: {
      enabled: true,
      state: "policy_requires_logs",
      error: "the tailnet requires network flow logs",
    },
  },
  failed: { status: { enabled: true, state: "error", error: "control server unreachable" } },
  keyLocked: { status: null, startError: new MeshError("key_locked", "keystore locked") },
  stateUnreadable: {
    status: null,
    startError: new MeshError("state_unreadable", "authentication failed"),
  },
  stateReset: { status: { enabled: false, state_reset: "protected_key_missing" } },
  discoveredNone: { status: ONLINE },
  discovered: {
    status: {
      ...ONLINE,
      error: "3 tailnet devices have no IPv4 address; Noli Mesh needs Tailscale IPv4 enabled",
      peers: [peer(SERVER_A, "studio", "n1"), peer(SERVER_B, "laptop", "n2")],
    },
  },
  pairingPending: {
    status: { ...ONLINE, peers: [peer(SERVER_A, "studio", "n1")], pairings: [atNow({})] },
  },
  pairingApproved: {
    status: {
      ...ONLINE,
      peers: [peer(SERVER_A, "studio", "n1")],
      pairings: [atNow({ state: "approved" })],
    },
  },
  // Fails closed: an alert and no confirm control.
  pairingMalformed: {
    status: {
      ...ONLINE,
      peers: [peer(SERVER_A, "studio", "n1")],
      pairings: [atNow({ state: "approved", code: "3f9a1c0e7b2d4a68" })],
    },
  },
  pairingExpired: { status: { ...ONLINE, pairings: [atNow({ state: "expired" })] } },
  pairingRejected: {
    status: {
      ...ONLINE,
      pairings: [atNow({ state: "error", error: "pairing closed before completion" })],
    },
  },
  pairedNext: {
    status: {
      ...ONLINE,
      servers: [STUDIO],
      peers: [peer(SERVER_A, "studio", "n1", true), peer(SERVER_B, "laptop", "n2")],
      pairings: [atNow({ state: "complete" })],
    },
  },
};

function Surface({ children }: { readonly children: ReactNode }) {
  const { colors } = useTheme();
  return <View style={{ backgroundColor: colors.screen, padding: 14, gap: 14 }}>{children}</View>;
}

const screenColour = (appearance: Appearance) =>
  mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;

beforeEach(() => {
  setDevice();
  jest.useFakeTimers({ now: NOW });
});
afterEach(() => jest.useRealTimers());

async function settle() {
  await act(async () => {
    await jest.runOnlyPendingTimersAsync();
  });
}

describe.each(["light", "dark"] as Appearance[])(
  `onboarding on ${DEVICE.name}, Evergruv %s`,
  (appearance) => {
    it.each(Object.keys(STAGES))("%s", async (name) => {
      const { status, startError } = STAGES[name]!;
      const fake = fakePort(status);
      if (startError) fake.failNext("start", startError.code, startError.message);
      if (name === "pairedNext") {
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
      }
      await render(
        <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
          <ThemeProvider appearance={appearance}>
            <MeshPortProvider value={fake.port}>
              <OnboardingScreen />
            </MeshPortProvider>
          </ThemeProvider>
        </SafeAreaProvider>,
      );
      await settle();
      const tree = screen.toJSON();
      expect(contrastFailures(tree, screenColour(appearance))).toEqual([]);
      expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
    });

    // Paired machine rows are Settings → Machines' (src/features/settings).
    it("Machines: recovery and outcomes", async () => {
      const fake = fakePort({ ...ONLINE, servers: [STUDIO] });
      const status = fake.port.latestStatus()!.status;
      await render(
        <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
          <ThemeProvider appearance={appearance}>
            <Surface>
              <RecoverySection status={status} recovery={IDLE} />
              <RecoveryOutcomeCard
                outcome={forgetOutcome({
                  machine: "studio",
                  pin: { ok: true },
                  unpaired: true,
                  cache: { ok: true },
                })}
                onDismiss={() => undefined}
                testID="forgotten"
              />
              <RecoveryOutcomeCard
                outcome={resetOutcome({
                  reset: { ok: false, error: new MeshError("reset_incomplete", "keystore failed") },
                  committed: true,
                  cache: { ok: true },
                })}
                onDismiss={() => undefined}
                testID="reset"
              />
            </Surface>
          </ThemeProvider>
        </SafeAreaProvider>,
      );
      const tree = screen.toJSON();
      expect(contrastFailures(tree, screenColour(appearance))).toEqual([]);
      expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
    });
  },
);
