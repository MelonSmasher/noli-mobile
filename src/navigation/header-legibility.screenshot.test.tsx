import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import {
  createNavigationContainerRef,
  createPathConfigForStaticNavigation,
  getStateFromPath,
  type NavigationState,
} from "@react-navigation/native";
import { act, render, screen } from "@testing-library/react-native";
import { Platform, processColor } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS, setDevice } from "../__render__/render-checks";
import { savedAppearance } from "../__render__/memory-file";
import { ThemedNavigation } from "../App";
import { AppearanceProvider } from "../appearance/AppearanceProvider";
import { AppDataContext } from "../data";
import { idleAppData } from "../features/conversation/__fixtures__/idle-data";
import { RootStack } from "./index";
import { LINKING } from "./linking";
import { ROUTE_MAP } from "./route-map";

// The phone on iOS 26+: GLASS_HEADER bars are transparent Liquid Glass over
// the content. Android (and iOS before 26) gets opaque headers.
jest.mock("../ui/GlassCapsule", () => ({
  ...jest.requireActual<object>("../ui/GlassCapsule"),
  LIQUID_GLASS:
    jest.requireActual<{ Platform: { OS: string } }>("react-native").Platform.OS === "ios",
}));

const linkingConfig = {
  initialRouteName: LINKING.config.initialRouteName,
  screens: createPathConfigForStaticNavigation(RootStack, LINKING.config, true)!,
};

type HostNode = { type: string; props: Record<string, unknown>; children: HostNode[] | null };

function findAllHosts(node: unknown, type: string, found: HostNode[] = []): HostNode[] {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) findAllHosts(child, type, found);
    return found;
  }
  const host = node as HostNode;
  if (host.type === type) found.push(host);
  findAllHosts(host.children, type, found);
  return found;
}

/** Alpha of a colour as React Native draws it (processColor's 0xAARRGGBB). */
function alpha(color: unknown): number {
  const processed = processColor(color as string);
  if (typeof processed !== "number") return 0;
  return ((processed >>> 24) & 0xff) / 255;
}

/** Routes that must show a see-through header on iOS 26+. */
const GLASS_ROUTES: Readonly<Record<string, true>> = {
  Home: true,
  Thread: true,
  Changes: true,
  Tasks: true,
};

beforeEach(() => setDevice());

/**
 * Regression: on iOS the transparent headers had no background, so the
 * title and buttons drew straight over the scrolled rows' text. Every shown
 * native header now either is opaque (the screen is laid out below it) or,
 * where it floats over the content, has the system chrome material behind it.
 * Form sheets draw their own title row above their scroll view (SheetScreen).
 */
describe.each(["light", "dark"] as Appearance[])(
  "header backgrounds, Evergruv %s",
  (appearance) => {
    it.each(ROUTE_MAP.map((entry) => [entry.route, entry] as const))("%s", async (route, entry) => {
      const ref = createNavigationContainerRef();
      await render(
        <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
          <AppDataContext value={idleAppData()}>
            <AppearanceProvider file={savedAppearance({ mode: appearance })}>
              <ThemedNavigation navigationRef={ref} />
            </AppearanceProvider>
          </AppDataContext>
        </SafeAreaProvider>,
      );
      await screen.findByTestId("home.screen");
      const state = getStateFromPath(entry.path, linkingConfig);
      if (state) await act(async () => ref.resetRoot(state as unknown as NavigationState));
      await screen.findByTestId(entry.testID);
      const headers = findAllHosts(screen.toJSON(), "RNSScreenStackHeaderConfig").filter(
        (header) => header.props.hidden !== true,
      );
      for (const header of headers) {
        const { translucent, blurEffect, backgroundColor } = header.props;
        if (translucent === true) {
          expect({ route, blurEffect }).toEqual({ route, blurEffect: "systemChromeMaterial" });
        } else {
          expect({ route, alpha: alpha(backgroundColor) }).toEqual({ route, alpha: 1 });
        }
      }
      if (GLASS_ROUTES[route]) {
        // The route's own header is on screen: see-through on iOS 26+, opaque elsewhere.
        const translucent = headers.filter((header) => header.props.translucent === true);
        expect(translucent.length > 0).toBe(Platform.OS === "ios");
      }
    });
  },
);
