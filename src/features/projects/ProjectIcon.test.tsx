import type { Project } from "@melonsmasher/noli-contracts";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { PixelRatio } from "react-native";

import { ThemeProvider } from "../../ui/theme";
import { STRESS_ICONS } from "../inbox/stress/icons";
import type { StoredProjectIcon } from "../../data";
import * as status from "../inbox/model/status";
import { ManualIconClock, storedIconCache } from "./__fixtures__/icon-cache";
import { ProjectIconCache, UNOBSERVED_ICONS } from "./icon-cache";
import { ProjectIcon, ProjectIconCacheContext, type ProjectIconProps } from "./ProjectIcon";

// Badges outside a navigator here; the route's visibility is a store tests set,
// so a change re-renders the (memoized) badge as the route's state would.
const mockRoute = {
  visible: true,
  listeners: new Set<() => void>(),
  set(visible: boolean) {
    this.visible = visible;
    for (const listener of this.listeners) listener();
  },
};
jest.mock("../../navigation/useRouteVisible", () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import("react")>("react");
  return {
    ...jest.requireActual<object>("../../navigation/useRouteVisible"),
    useRouteVisible: () =>
      useSyncExternalStore(
        (listener: () => void) => {
          mockRoute.listeners.add(listener);
          return () => mockRoute.listeners.delete(listener);
        },
        () => mockRoute.visible,
      ),
  };
});

const NOLI: Project = {
  id: "p1",
  name: "noli-mobile",
  is_git: true,
  path: "/src/noli",
  revision: 1,
};
const ICON = STRESS_ICONS.p0!;
const uriOf = (size: number) => ICON.variants.find((variant) => variant.size === size)!.data_url;

async function renderIcon(props: Partial<ProjectIconProps>, cache: ProjectIconCache | null) {
  const icon = <ProjectIcon machineId="mac" project={NOLI} testID="icon" {...props} />;
  await render(
    <ThemeProvider appearance="dark">
      {cache ? <ProjectIconCacheContext value={cache}>{icon}</ProjectIconCacheContext> : icon}
    </ThemeProvider>,
  );
  await act(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
}

/** The badge is decoration (its row names the project), so it is hidden from accessibility. */
const HIDDEN = { includeHiddenElements: true };

afterEach(() => {
  mockRoute.visible = true;
  jest.restoreAllMocks();
});

describe("ProjectIcon (desktop ProjectBadge)", () => {
  it("shows the project's icon at the variant for its size and the screen's pixel ratio", async () => {
    jest.spyOn(PixelRatio, "get").mockReturnValue(3);
    await renderIcon({}, storedIconCache([{ machineId: "mac", project: NOLI, asset: ICON }]));
    const image = screen.getByTestId("icon.image");
    expect(image.props.source).toEqual({ uri: uriOf(78) });
    expect(image.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ width: 20, height: 20 })]),
    );
  });

  it("picks a smaller variant on a 2x screen and for the inline size", async () => {
    jest.spyOn(PixelRatio, "get").mockReturnValue(2);
    await renderIcon(
      { size: "inline" },
      storedIconCache([{ machineId: "mac", project: NOLI, asset: ICON }]),
    );
    expect(screen.getByTestId("icon.image").props.source).toEqual({ uri: uriOf(32) });
  });

  it("falls back to the project's two letters without an icon", async () => {
    await renderIcon({}, storedIconCache([{ machineId: "mac", project: NOLI, asset: null }]));
    expect(screen.queryByTestId("icon.image")).toBeNull();
    expect(screen.getByTestId("icon", HIDDEN)).toHaveTextContent("NM");
  });

  it("falls back when the image fails to decode", async () => {
    await renderIcon({}, storedIconCache([{ machineId: "mac", project: NOLI, asset: ICON }]));
    await act(async () => fireEvent(screen.getByTestId("icon.image"), "error"));
    expect(screen.queryByTestId("icon.image")).toBeNull();
    expect(screen.getByTestId("icon", HIDDEN)).toHaveTextContent("NM");
  });

  it("names an unknown project by its id", async () => {
    await renderIcon({ project: null, fallbackId: "dotfiles" }, storedIconCache([]));
    expect(screen.getByTestId("icon", HIDDEN)).toHaveTextContent("DO");
  });

  it("shows a ghost, no letters, for a project-less thread", async () => {
    await renderIcon({ project: null, fallbackId: null }, storedIconCache([]));
    expect(screen.getByTestId("icon", HIDDEN)).toHaveTextContent("");
  });

  it("shows the fallback where no icon cache exists", async () => {
    await renderIcon({}, null);
    expect(screen.getByTestId("icon", HIDDEN)).toHaveTextContent("NM");
  });

  it("doesn't re-render for a new revision of the same project", async () => {
    const cache = storedIconCache([{ machineId: "mac", project: NOLI, asset: ICON }]);
    const subscribe = jest.spyOn(cache, "subscribe");
    await renderIcon({}, cache);
    const calls = subscribe.mock.calls.length;
    await screen.rerender(
      <ThemeProvider appearance="dark">
        <ProjectIconCacheContext value={cache}>
          <ProjectIcon machineId="mac" project={{ ...NOLI, revision: 2 }} testID="icon" />
        </ProjectIconCacheContext>
      </ThemeProvider>,
    );
    expect(subscribe.mock.calls.length).toBe(calls);
    expect(screen.getByTestId("icon.image")).toBeOnTheScreen();
  });

  it("drops its subscription while its route is covered, holding the icon it showed (review P2)", async () => {
    const cache = storedIconCache([{ machineId: "mac", project: NOLI, asset: ICON }]);
    const unsubscribed = jest.fn();
    const subscribe = cache.subscribe.bind(cache);
    jest.spyOn(cache, "subscribe").mockImplementation((checkout, listener) => {
      const stop = subscribe(checkout, listener);
      return () => {
        unsubscribed();
        stop();
      };
    });
    await renderIcon({}, cache);
    expect(cache.subscribe).toHaveBeenCalledTimes(1);
    await act(async () => mockRoute.set(false));
    expect(unsubscribed).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("icon.image")).toBeOnTheScreen();
    await act(async () => mockRoute.set(true));
    expect(cache.subscribe).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("icon.image")).toBeOnTheScreen();
  });

  describe("an icon evicted from memory, shown again (no flash)", () => {
    const OTHERS = Array.from({ length: UNOBSERVED_ICONS + 1 }, (_, index) => ({
      machineId: "mac",
      projectId: `other${index}`,
      path: `/src/other${index}`,
      repositoryKey: null,
      cloning: false,
    }));

    /** Offline machines; the store answers at once, or holds its reads while `gate` is set. */
    function gatedCache(stored: Map<string, StoredProjectIcon>) {
      const gate = { held: false, waiting: [] as (() => void)[] };
      const none = () => () => undefined;
      const cache = new ProjectIconCache(
        {
          online: () => false,
          namespace: () => "ns",
          subscribeServers: none,
          subscribeCleared: none,
          active: () => true,
          subscribeActive: none,
          load: (_machineId, projectIds) => {
            const answer = () =>
              new Map(
                projectIds.flatMap((id) =>
                  stored.has(id) ? [[id, stored.get(id)!] as const] : [],
                ),
              );
            if (!gate.held) return Promise.resolve(answer());
            return new Promise((resolve) => gate.waiting.push(() => resolve(answer())));
          },
          shared: () => Promise.resolve(null),
          read: () => Promise.reject(new Error("offline")),
          save: () => Promise.resolve(),
          prune: () => Promise.resolve(),
        },
        new ManualIconClock(),
      );
      return { cache, gate };
    }

    const flush = () =>
      act(async () => {
        for (let round = 0; round < 4; round++) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      });

    /** Shows NOLI, covers it, and pushes it out of memory with other icons. */
    async function evicted(stored: Map<string, StoredProjectIcon>) {
      stored.set(NOLI.id, { path: NOLI.path, repositoryKey: null, asset: ICON, checkedMs: 0 });
      for (const other of OTHERS) {
        stored.set(other.projectId, {
          path: other.path,
          repositoryKey: null,
          asset: ICON,
          checkedMs: 0,
        });
      }
      const { cache, gate } = gatedCache(stored);
      await renderIcon({}, cache);
      const shown = screen.getByTestId("icon.image").props.source;
      await act(async () => mockRoute.set(false));
      for (const other of OTHERS) {
        const stop = cache.subscribe(other, () => undefined);
        await flush();
        stop();
      }
      const checkout = {
        machineId: "mac",
        projectId: NOLI.id,
        path: NOLI.path,
        repositoryKey: null,
        cloning: false,
      };
      expect(cache.get(checkout)).toBeNull();
      // Its route covered, the badge still shows what it showed.
      expect(screen.getByTestId("icon.image").props.source).toEqual(shown);
      return { gate, shown };
    }

    it("keeps the image it showed until the store read resolves, never the fallback", async () => {
      const letters = jest.spyOn(status, "badgeInitials");
      const { gate, shown } = await evicted(new Map());
      letters.mockClear();
      gate.held = true;
      await act(async () => mockRoute.set(true));
      await flush();
      expect(gate.waiting).toHaveLength(1);
      expect(screen.getByTestId("icon.image").props.source).toEqual(shown);
      gate.held = false;
      await act(async () => gate.waiting.splice(0).forEach((resolve) => resolve()));
      await flush();
      expect(screen.getByTestId("icon.image").props.source).toEqual(shown);
      // Not once through the two-letter fallback in between.
      expect(letters).not.toHaveBeenCalled();
    });

    it("switches once the store read says the icon is gone", async () => {
      const stored = new Map<string, StoredProjectIcon>();
      const { gate } = await evicted(stored);
      stored.set(NOLI.id, { path: NOLI.path, repositoryKey: null, asset: null, checkedMs: 1 });
      gate.held = true;
      await act(async () => mockRoute.set(true));
      await flush();
      expect(screen.getByTestId("icon.image")).toBeOnTheScreen();
      await act(async () => gate.waiting.splice(0).forEach((resolve) => resolve()));
      await flush();
      expect(screen.queryByTestId("icon.image")).toBeNull();
      expect(screen.getByTestId("icon", HIDDEN)).toHaveTextContent("NM");
    });
  });
});
