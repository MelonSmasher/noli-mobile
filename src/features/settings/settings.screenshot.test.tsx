import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import type { ConnectionState } from "@melonsmasher/noli-contracts";
import { screen } from "@testing-library/react-native";

import { contrastFailures, DEVICE, setDevice, stable } from "../../__render__/render-checks";
import { BUNDLED_THEME, mobileColorsFor, variantFor } from "../../ui/theme";
import { SAMPLE_PREFERENCES, serverInfo } from "./__fixtures__/server";
import { MachineScreen } from "./MachineScreen";
import { MachinesScreen } from "./MachinesScreen";
import { MAC, renderWith, type SettingsData, startSettingsData } from "./__fixtures__/harness";

jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual<object>("@react-navigation/native"),
  useNavigation: () => ({ navigate: () => undefined, setOptions: () => undefined }),
}));

const CONNECTED: ConnectionState = {
  state: "connected",
  server: { server_id: "srv-1" } as never,
  session: { method: "paired_key", session_id: "session-1" } as never,
  features: ["threads", "terminal"],
};

let h: SettingsData;
beforeEach(async () => {
  setDevice();
  h = await startSettingsData();
});
afterEach(() => h.stop());

const screenColour = (appearance: Appearance) =>
  mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen;

function baseline(appearance: Appearance) {
  const tree = screen.toJSON();
  expect(contrastFailures(tree, screenColour(appearance))).toEqual([]);
  expect(Array.isArray(tree) || !tree ? tree : stable(tree)).toMatchSnapshot();
}

describe.each(["light", "dark"] as Appearance[])(
  `Settings on ${DEVICE.name}, Evergruv %s`,
  (appearance) => {
    it("Machines: paired machines in every status", async () => {
      await h.setMachines([
        { id: MAC, label: "studio", state: CONNECTED },
        {
          id: "b".repeat(64),
          label: "laptop",
          state: { state: "connecting", attempt: 2, stage: "handshake" },
        },
        {
          id: "c".repeat(64),
          label: "nas",
          state: {
            state: "reconnecting",
            attempt: 3,
            code: "server_unreachable",
            reason: "no route",
            retry_in_ms: 8000,
          },
        },
        {
          id: "d".repeat(64),
          label: "old-mac",
          state: { state: "failed", code: "session_revoked", reason: "revoked" },
        },
      ]);
      await renderWith(h, <MachinesScreen />, appearance);
      await h.sendItem("server", serverInfo({ agents: [] }));
      baseline(appearance);
    });

    it("Machine: versions, agents and read-only preferences", async () => {
      await h.setMachines([{ id: MAC, label: "studio", state: CONNECTED }]);
      await renderWith(
        h,
        <MachineScreen route={{ params: { machine: MAC } } as never} />,
        appearance,
      );
      await h.sendItem("server", serverInfo());
      await h.sendItem("preferences", SAMPLE_PREFERENCES);
      baseline(appearance);
    });
  },
);
