import { createStaticNavigation } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, render, screen } from "@testing-library/react-native";
import { processColor } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../__render__/render-checks";
import { AppDataContext } from "../data";
import { idleAppData } from "../features/conversation/__fixtures__/idle-data";
import { MENU_IMAGES } from "../ui/menu-images";
import { ThemeProvider } from "../ui/theme";
import { ThreadHeaderActions } from "./ThreadScreen";

// Every entry the thread menu can show: a GitLab project's
// Tasks entry and a playing radio, besides Find, Terminal, Agents and Session.
jest.mock("../features/tasks/tasks-entry", () => ({
  useTasksEntry: () => ({ title: "Tasks on GitLab", image: "noli_menu_gitlab", forge: "gitlab" }),
}));
jest.mock("../features/radio/hooks", () => ({
  ...jest.requireActual("../features/radio/hooks"),
  useRadio: () => [{ settings: { enabled: true }, status: "live" }, {}],
}));

interface Action {
  readonly id: string;
  readonly image?: string;
  readonly imageColor?: unknown;
}

const mockFind = jest.fn();

function Probe() {
  return (
    <ThreadHeaderActions
      params={{ machine: "workstation", thread: "t1" }}
      project="noli-mobile"
      activeAgents={2}
      onFind={mockFind}
    />
  );
}

const Navigation = createStaticNavigation(
  createNativeStackNavigator({ screenOptions: { headerShown: false }, screens: { Probe } }),
);

async function menuActions(appearance: "light" | "dark"): Promise<readonly Action[]> {
  await render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <AppDataContext value={idleAppData()}>
        <ThemeProvider appearance={appearance}>
          <Navigation linking={{ enabled: false, prefixes: [] }} />
        </ThemeProvider>
      </AppDataContext>
    </SafeAreaProvider>,
  );
  return (await screen.findByTestId("thread.more")).props.actions as Action[];
}

/** The alpha byte of a colour as the native menu receives it (ARGB). */
function alpha(color: unknown): number {
  const native = typeof color === "number" ? color : processColor(color as string);
  if (typeof native !== "number") throw new Error(`not a colour: ${String(color)}`);
  return (native >>> 24) & 0xff;
}

it("shows Agents with the presentation ghost, as desktop's agents tool does", () => {
  expect(MENU_IMAGES.agents).toBe("noli_menu_ghost");
});

describe.each(["light", "dark"] as const)("the thread menu, %s", (appearance) => {
  it("gives every entry a generated Noli icon in an opaque tint", async () => {
    const actions = await menuActions(appearance);
    expect(actions.map((action) => action.id)).toEqual([
      "find",
      "terminal",
      "agents",
      "tasks",
      "session",
      "radio",
    ]);
    for (const action of actions) {
      expect(action.image).toMatch(/^noli_menu_/);
      // iOS draws the image in imageColor as is; an omitted one arrives as 0, transparent.
      expect(alpha(action.imageColor)).toBe(0xff);
    }
    expect(Object.fromEntries(actions.map((action) => [action.id, action.image]))).toEqual({
      find: MENU_IMAGES.find,
      terminal: MENU_IMAGES.terminal,
      agents: MENU_IMAGES.agents,
      tasks: MENU_IMAGES.gitlab,
      session: MENU_IMAGES.session,
      radio: MENU_IMAGES.radio,
    });
  });
});

// The floating find button left the timeline with the turn controls.
it("opens the conversation's find bar from Find", async () => {
  await menuActions("dark");
  const menu = screen.getByTestId("thread.more");
  await act(() =>
    (menu.props.onPressAction as (event: unknown) => void)({ nativeEvent: { event: "find" } }),
  );
  expect(mockFind).toHaveBeenCalledTimes(1);
});
