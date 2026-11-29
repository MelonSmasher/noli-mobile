import type {
  ChangeRequest,
  FileChange,
  FileDiff,
  ForgeResourceHandle,
  Project,
  RepositoryIdentity,
  ThreadSummary,
  UiCommand,
  UiCommandResult,
  WorkspaceGitState,
  WorkspaceState,
} from "@melonsmasher/noli-contracts";
import { parseContextReferences } from "@melonsmasher/noli-presentation/composer";
import {
  createNavigationContainerRef,
  NavigationContainer,
  type NavigationContainerRefWithCurrent,
  type ParamListBase,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import type { ReactElement, ReactNode } from "react";
import { Alert, Linking, Text, type AlertButton } from "react-native";

import { AppDataContext } from "../../data/hooks";
import { threadSummary } from "../../storage/testing/fixtures";
import { TestStorage } from "../../storage/testing/harness";
import { Providers } from "../conversation/__fixtures__/render";
import { handleParam } from "../tasks/routes";
import { facadeOrder } from "../tasks/testing/facade-order";
import { TASKS_FEATURES } from "../tasks/testing/real-data";
import { checkOutcome, push, requestReview } from "./actions";
import { ChangesFilesScreen } from "./ChangesFilesScreen";
import { ChangesScreen, gitMenuItems } from "./ChangesScreen";
import { CreateReviewScreen } from "./CreateReviewScreen";
import { diffVersion, LAZY, workspaceFeed, WorkspaceFeed } from "./feed";
import { useChangesBadge } from "./hooks";
import { NO_HEAD, NOT_THIS_REVIEW } from "./linked-review";
import { MACHINE, startData, THREAD, type RealData } from "./testing/real-data";

/**
 * The list handle the screen scrolls: like LegendList, it places rows it
 * hasn't measured at estimated positions, and measures them (moving every
 * header below the overview down) once a scroll first brings them into view.
 * It knows the rows it was last rendered with, so a row's index follows
 * rows inserted above it; `onScroll` lets a test change the data mid-jump.
 *
 * Also as LegendList does: `positionAtIndex` leaves out the list header
 * (`header`) while scrolls count it; with `defer` a scroll request waits
 * until `flush()`, and any newer request (scrollToItem included) drops the
 * queued one; with `stuck` scrolls never move the list.
 */
const mockList = {
  offset: 0,
  index: -1,
  measured: false,
  keys: [] as string[],
  onScroll: null as (() => void) | null,
  header: 0,
  defer: false,
  stuck: false,
  token: 0,
  calls: 0,
  queued: null as (() => void) | null,
  mvcp: null as {
    shouldRestorePosition?: (item: unknown, index: number, data: readonly unknown[]) => boolean;
  } | null,
  /** Whether the list is holding the row with `key` in place. */
  anchored(key: string): boolean {
    return !!mockList.mvcp?.shouldRestorePosition?.({ key }, 0, []);
  },
  position(index: number): number {
    return index * 20 + (mockList.measured ? 300 : 0);
  },
  apply(index: number) {
    if (mockList.stuck) return;
    mockList.index = index;
    mockList.offset = mockList.position(index) + mockList.header;
    mockList.measured = true;
    mockList.onScroll?.();
  },
  async scrollToIndex({ index }: { index: number }) {
    mockList.calls++;
    const token = ++mockList.token;
    if (!mockList.defer) return mockList.apply(index);
    const { promise, resolve } = Promise.withResolvers<void>();
    mockList.queued = () => {
      if (token === mockList.token) mockList.apply(index);
      resolve();
    };
    return promise;
  },
  async scrollToItem() {
    // A newer request: the queued one is dropped, and an unknown item scrolls nowhere.
    mockList.token++;
    const queued = mockList.queued;
    mockList.queued = null;
    queued?.();
  },
  flush() {
    const queued = mockList.queued;
    mockList.queued = null;
    queued?.();
  },
  async scrollToOffset({ offset }: { offset: number }) {
    mockList.offset = offset;
    mockList.measured = true;
  },
  scrollToEnd: () => undefined,
  getState: () => ({
    scroll: mockList.offset,
    start: 0,
    end: Number.MAX_SAFE_INTEGER,
    isAtEnd: false,
    indexByKey: (key: string) => {
      const index = mockList.keys.indexOf(key);
      return index < 0 ? undefined : index;
    },
    positionAtIndex: (index: number) => mockList.position(index),
  }),
};
beforeEach(() =>
  Object.assign(mockList, {
    offset: 0,
    index: -1,
    measured: false,
    keys: [],
    onScroll: null,
    header: 0,
    defer: false,
    stuck: false,
    token: 0,
    calls: 0,
    queued: null,
  }),
);

// LegendList mounts rows only after native layout; render every row, and keep its props reachable.
jest.mock("@legendapp/list/react-native", () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual("react");
  const { View: MockView } = jest.requireActual("react-native");
  return {
    LegendList: forwardRef(function MockList(props: never, ref: unknown) {
      const p = props as {
        data: readonly unknown[];
        keyExtractor: (item: unknown) => string;
        renderItem: (info: { item: unknown; index: number }) => ReactElement;
        ListHeaderComponent?: ReactElement | null;
        ListEmptyComponent?: ReactElement | null;
        testID?: string;
        onViewableItemsChanged?: unknown;
        onScrollBeginDrag?: unknown;
        maintainVisibleContentPosition?: {
          shouldRestorePosition?: (
            item: unknown,
            index: number,
            data: readonly unknown[],
          ) => boolean;
        };
      };
      // The list's current rows, read by the handle (as LegendList's indexByKey does),
      // and maintainVisibleContentPosition: when rows change, the first row the
      // config restores keeps its place on screen.
      useImperativeHandle(ref, () => {
        const keys = p.data.map(p.keyExtractor);
        const restore = p.maintainVisibleContentPosition?.shouldRestorePosition;
        if (restore) {
          const at = p.data.findIndex((item, index) => restore(item, index, p.data));
          const before = at < 0 ? -1 : mockList.keys.indexOf(keys[at]!);
          if (at >= 0 && before >= 0 && before !== at) mockList.offset += (at - before) * 20;
        }
        return Object.assign(mockList, { keys, mvcp: p.maintainVisibleContentPosition ?? null });
      });
      return (
        <MockView
          testID={p.testID}
          {...{
            onViewableItemsChanged: p.onViewableItemsChanged,
            onScrollBeginDrag: p.onScrollBeginDrag,
          }}
        >
          {p.ListHeaderComponent}
          {p.data.length ? null : p.ListEmptyComponent}
          {p.data.map((entry, index) => (
            <MockView key={p.keyExtractor(entry)}>{p.renderItem({ item: entry, index })}</MockView>
          ))}
        </MockView>
      );
    }),
  };
});

// Native menus: render the trigger, keep the actions and the handler reachable.
jest.mock("@react-native-menu/menu", () => {
  const { View: MockView } = jest.requireActual("react-native");
  return {
    MenuView: ({
      children,
      testID,
      actions,
      onPressAction,
    }: {
      children: ReactNode;
      testID?: string;
      actions: unknown;
      onPressAction: unknown;
    }) => (
      <MockView testID={testID} {...{ actions, onPressAction }}>
        {children}
      </MockView>
    ),
  };
});

const HEAD = "0123456789abcdef0123456789abcdef01234567";

function git(overrides: Partial<WorkspaceGitState> = {}): WorkspaceGitState {
  return {
    is_git: true,
    has_commits: true,
    head: HEAD,
    branch: "feature",
    default_branch: "main",
    upstream: "origin/feature",
    ahead: 2,
    behind: 0,
    dirty: true,
    remotes: [
      {
        name: "origin",
        fetch_url: "ssh://git@git.example.com/team/app.git",
        push_url: "ssh://git@git.example.com/team/app.git",
        identity: {
          forge: "gitlab",
          host: "git.example.com",
          key: "git.example.com/team/app",
          path: "team/app",
          remote: "origin",
          origin: "https://git.example.com",
          stable: { provider: "gitlab", project_id: "42" } as never,
          web_url: "https://git.example.com/team/app",
        },
      },
    ],
    target: null,
    checked_ms: 1_760_000_000_000,
    ...overrides,
  };
}

const file = (path: string, overrides: Partial<FileChange> = {}): FileChange => ({
  path,
  kind: "modified",
  additions: 1,
  deletions: 1,
  ...overrides,
});

function state(changes: FileChange[], overrides: Partial<WorkspaceState> = {}): WorkspaceState {
  return {
    thread_id: THREAD,
    changes,
    checked_ms: 1_760_000_000_000,
    content_id: "c1",
    git: git(),
    ...overrides,
  };
}

const APP_DIFF = [
  "diff --git a/src/app.ts b/src/app.ts",
  "@@ -1,3 +1,3 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  " const c = 4;",
  "",
].join("\n");

const DIFFS: Record<string, FileDiff> = {
  "src/app.ts": { path: "src/app.ts", diff: APP_DIFF, binary: false },
  "logo.png": { path: "logo.png", diff: "", binary: true },
  "notes.md": { path: "notes.md", diff: "@@ -0,0 +1,1 @@\n+new\n", binary: false },
};

const FILES = [
  file("src/app.ts"),
  file("logo.png"),
  file("notes.md", { kind: "untracked", additions: 1, deletions: 0 }),
];

const SUMMARY = (overrides: Partial<ThreadSummary> = {}) =>
  threadSummary(THREAD, 4, { title: "Fix the counter", ...overrides });

const stores: TestStorage[] = [];
afterAll(() => stores.forEach((store) => store.dispose()));

let env: RealData;
let alerts: { title: string; message: string | undefined; buttons: AlertButton[] }[];
let openURL: jest.SpyInstance;

beforeEach(async () => {
  const storage = new TestStorage();
  stores.push(storage);
  env = await startData(storage);
  env.reads.set("workspace.diff", (command) => {
    const path = (command as Extract<UiCommand, { command: "workspace.diff" }>).path;
    const diff = DIFFS[path];
    return diff
      ? { result: { command: "workspace.diff", result: diff } }
      : { error: { class: "input", code: "not_found", message: `No diff for ${path}` } };
  });
  env.reads.set("workspace.refresh_git", () => ({
    result: { command: "workspace.refresh_git", result: git() },
  }));
  env.reads.set("workspace.git", () => ({ result: { command: "workspace.git", result: git() } }));
  alerts = [];
  jest.spyOn(Alert, "alert").mockImplementation((title, message, buttons) => {
    alerts.push({ title: title ?? "", message: message ?? undefined, buttons: buttons ?? [] });
  });
  // React Native's Jest preset makes Linking.openURL a jest.fn, which spyOn
  // returns as is: its calls would carry over from earlier tests.
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  openURL.mockClear();
});

afterEach(async () => {
  jest.restoreAllMocks();
  await env.stop();
});

/** What a probe of the thread route shows: that the screen went back to the thread. */
function ThreadProbe() {
  const badge = useChangesBadge(MACHINE, THREAD);
  return <Text testID="probe.thread">{`badge:${badge ?? "none"}`}</Text>;
}

/** A Tasks route the screen opens (TaskReview, TaskCi): its name and params. */
function RouteProbe({ route }: { readonly route: { name: string; params?: object } }) {
  return <Text testID={`probe.${route.name}`}>{JSON.stringify(route.params)}</Text>;
}

const Stack = createNativeStackNavigator();

async function open(data = env.data): Promise<NavigationContainerRefWithCurrent<ParamListBase>> {
  const ref = createNavigationContainerRef<ParamListBase>();
  await render(
    <AppDataContext.Provider value={data}>
      <Providers surface={false}>
        <NavigationContainer ref={ref}>
          <Stack.Navigator initialRouteName="Thread">
            <Stack.Screen name="Thread" component={ThreadProbe} />
            <Stack.Screen name="Changes" component={ChangesScreen as never} />
            <Stack.Screen name="ChangesFiles" component={ChangesFilesScreen as never} />
            <Stack.Screen name="CreateReview" component={CreateReviewScreen as never} />
            <Stack.Screen name="TaskReview" component={RouteProbe as never} />
            <Stack.Screen name="TaskCi" component={RouteProbe as never} />
          </Stack.Navigator>
        </NavigationContainer>
      </Providers>
    </AppDataContext.Provider>,
  );
  await act(async () => {
    ref.navigate("Changes", { machine: MACHINE, thread: THREAD });
  });
  return ref;
}

/** One turn of the macrotask queue. */
function tick(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

async function settleAll() {
  await act(async () => {
    for (let index = 0; index < 5; index++) await tick();
  });
}

function press(alert: { buttons: AlertButton[] }, text: string) {
  const button = alert.buttons.find((candidate) => candidate.text === text);
  if (!button?.onPress) throw new Error(`No ${text} button`);
  return act(async () => {
    button.onPress!();
    for (let index = 0; index < 10; index++) await tick();
  });
}

const admittedNames = () => env.admitted().map((entry) => entry.command.command);

/** The header's Git menu: its entries as the native menu receives them. */
type GitItem = {
  id: string;
  title: string;
  subtitle?: string;
  attributes?: { disabled?: boolean };
};
const gitItem = (id: string): GitItem => {
  const items = screen.getByTestId("changes.git").props.actions as GitItem[];
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`No ${id} in the Git menu`);
  return item;
};
const gitDisabled = (id: string) => gitItem(id).attributes?.disabled === true;
/** Chooses a Git menu entry as the native menu reports it. */
const chooseGit = (id: string) =>
  act(async () =>
    fireEvent(screen.getByTestId("changes.git"), "pressAction", { nativeEvent: { event: id } }),
  );
const diffReads = () =>
  env
    .read()
    .filter((command) => command.command === "workspace.diff")
    .map((command) => (command as Extract<UiCommand, { command: "workspace.diff" }>).path);

describe("the list and the badge", () => {
  it("shows — before the first state, then matches the server's list including untracked", async () => {
    await render(
      <AppDataContext.Provider value={env.data}>
        <Providers surface={false}>
          <ThreadProbe />
        </Providers>
      </AppDataContext.Provider>,
    );
    await settleAll();
    expect(screen.getByTestId("probe.thread")).toHaveTextContent("badge:—");
    await env.workspace(state(FILES));
    expect(screen.getByTestId("probe.thread")).toHaveTextContent("badge:3");
    await env.workspace(state([]));
    expect(screen.getByTestId("probe.thread")).toHaveTextContent("badge:0");
  });

  it("lists every file with kind and counts, and loads diffs lazily", async () => {
    const many = [...FILES, file("a.ts"), file("b.ts")];
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(many));
    await settleAll();
    expect(screen.getByTestId("changes.totals")).toHaveTextContent("5 files +5 −4");
    for (const changed of many)
      expect(screen.getByTestId(`changes.file.${changed.path}`)).toBeTruthy();
    // Only the first files are fetched up front; the others when they scroll into view.
    expect(diffReads().sort()).toEqual(["logo.png", "notes.md", "src/app.ts"]);
    expect(screen.getByText("Binary file changed")).toBeTruthy();
    expect(screen.getByTestId("changes.line.src/app.ts.4")).toBeTruthy();
    const list = screen.getByTestId("changes.list");
    await act(async () => {
      (list.props.onViewableItemsChanged as (info: unknown) => void)({
        viewableItems: [{ item: { type: "notice", path: "a.ts", retry: false } }],
      });
    });
    await settleAll();
    expect(diffReads()).toContain("a.ts");
    expect(diffReads()).not.toContain("b.ts");
  });

  it("refetches a loaded diff when the workspace's contents change", async () => {
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    const before = diffReads().filter((path) => path === "src/app.ts").length;
    await env.workspace(state(FILES, { content_id: "c2" }));
    await settleAll();
    expect(diffReads().filter((path) => path === "src/app.ts").length).toBe(before + 1);
  });

  it("shows a clean workspace as clean", async () => {
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state([]));
    await settleAll();
    expect(screen.getByText("No uncommitted changes")).toBeTruthy();
  });

  it("folds a file marked viewed, keeps the mark on the device and drops it when the file changes", async () => {
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await act(async () => fireEvent.press(screen.getByTestId("changes.file.src/app.ts.viewed")));
    expect(screen.queryByTestId("changes.line.src/app.ts.4")).toBeNull();
    await act(() => workspaceFeed(env.data, MACHINE, THREAD).flush());
    const saved = await env.data.snapshots.get<{ viewed: Record<string, unknown> }>(
      MACHINE,
      `changes.viewed/${THREAD}`,
    );
    expect(Object.keys(saved!.value.viewed)).toEqual(["src/app.ts"]);
    // New counts: no longer viewed, so it unfolds.
    await env.workspace(
      state([file("src/app.ts", { additions: 2 }), ...FILES.slice(1)], { content_id: "c2" }),
    );
    await settleAll();
    expect(screen.getByTestId("changes.line.src/app.ts.4")).toBeTruthy();
  });

  it("jumps to a file chosen in the Files sheet", async () => {
    const ref = await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await act(async () => ref.navigate("ChangesFiles", { machine: MACHINE, thread: THREAD }));
    await act(async () => fireEvent.changeText(screen.getByTestId("changesFiles.search"), "notes"));
    expect(screen.queryByTestId("changesFiles.file.src/app.ts")).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId("changesFiles.file.notes.md")));
    expect(ref.getCurrentRoute()?.name).toBe("Changes");
  });

  it("lands the first jump on the file's header though the rows above weren't measured (#57)", async () => {
    const ref = await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await act(async () => ref.navigate("ChangesFiles", { machine: MACHINE, thread: THREAD }));
    await act(async () => fireEvent.press(screen.getByTestId("changesFiles.file.notes.md")));
    await settleAll();
    await settleAll();
    // It scrolled to notes.md's header, and where that header is after measuring.
    expect(mockList.index).toBeGreaterThan(0);
    expect(mockList.measured).toBe(true);
    expect(mockList.offset).toBe(mockList.position(mockList.index));
  });

  it("lands on the last file when the diffs above it arrive during the jump (#57, device)", async () => {
    // The device's fresh open: the first files are loaded, two big ones above
    // the target are not, and their diffs land while the jump runs, adding
    // rows above the target's header.
    const big = (path: string) => ({
      path,
      diff: `@@ -0,0 +1,120 @@\n${Array.from({ length: 120 }, (_, at) => `+line ${at}`).join("\n")}\n`,
      binary: false,
    });
    const files = [
      ...FILES,
      file("gen/a.ts", { kind: "untracked", additions: 120, deletions: 0 }),
      file("gen/b.ts", { kind: "untracked", additions: 120, deletions: 0 }),
      file("tsconfig.json"),
    ];
    DIFFS["gen/a.ts"] = big("gen/a.ts");
    DIFFS["gen/b.ts"] = big("gen/b.ts");
    DIFFS["tsconfig.json"] = {
      path: "tsconfig.json",
      diff: "@@ -1 +1 @@\n-a\n+b\n",
      binary: false,
    };
    try {
      const ref = await open();
      await env.thread(SUMMARY());
      await env.workspace(state(files));
      await settleAll();
      const feed = workspaceFeed(env.data, MACHINE, THREAD);
      expect(feed.diffs.get().has("gen/a.ts")).toBe(false);
      mockList.onScroll = () => {
        mockList.onScroll = null;
        feed.requestDiff("gen/a.ts");
        feed.requestDiff("gen/b.ts");
      };
      await act(async () => ref.navigate("ChangesFiles", { machine: MACHINE, thread: THREAD }));
      await act(async () => fireEvent.press(screen.getByTestId("changesFiles.file.tsconfig.json")));
      // Long enough for the diffs to land and the jump to settle on the header.
      await act(async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 1_500);
        await promise;
      });
      const header = mockList.keys.indexOf("f:tsconfig.json");
      expect(feed.diffs.get().get("gen/a.ts")?.state).toBe("loaded");
      expect(header).toBeGreaterThan(240);
      expect(mockList.offset).toBe(mockList.position(header));
    } finally {
      delete DIFFS["gen/a.ts"];
      delete DIFFS["gen/b.ts"];
      delete DIFFS["tsconfig.json"];
    }
  });
});

describe("jump regressions", () => {
  const wait = (ms: number) =>
    act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, ms);
      await promise;
    });

  async function jumpTo(path: string) {
    const ref = await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await act(async () => ref.navigate("ChangesFiles", { machine: MACHINE, thread: THREAD }));
    await act(async () => fireEvent.press(screen.getByTestId(`changesFiles.file.${path}`)));
    await settleAll();
    return ref;
  }

  it("1: settles with the overview above the rows instead of re-scrolling to the cap", async () => {
    mockList.header = 250;
    const ref = await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await act(async () =>
      fireEvent(screen.getByTestId("changes.listHeader"), "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 250 } },
      }),
    );
    await act(async () => ref.navigate("ChangesFiles", { machine: MACHINE, thread: THREAD }));
    await act(async () => fireEvent.press(screen.getByTestId("changesFiles.file.notes.md")));
    await wait(1_200);
    const header = mockList.keys.indexOf("f:notes.md");
    expect(mockList.offset).toBe(mockList.position(header) + 250);
    // One or two scrolls, then it held: not a scroll on every frame.
    expect(mockList.calls).toBeLessThanOrEqual(3);
    expect(screen.queryByTestId("changes.jumpNotice")).toBeNull();
  });

  it("2: a drag ends the jump for good: its queued scroll never runs, and release doesn't resume it", async () => {
    mockList.defer = true;
    await jumpTo("notes.md");
    expect(mockList.queued).not.toBeNull();
    const callsAtDrag = mockList.calls;
    const list = screen.getByTestId("changes.list");
    await act(async () => (list.props.onScrollBeginDrag as () => void)());
    // The deferred scroll comes due after the user took over.
    await act(async () => mockList.flush());
    await wait(400);
    expect(mockList.offset).toBe(0);
    expect(mockList.calls).toBe(callsAtDrag);
  });

  it("3: leaving the screen ends a jump; its queued scroll never runs", async () => {
    mockList.defer = true;
    const ref = await jumpTo("notes.md");
    const callsAtBlur = mockList.calls;
    await act(async () => ref.navigate("CreateReview", { machine: MACHINE, thread: THREAD }));
    await act(async () => mockList.flush());
    await wait(300);
    expect(mockList.offset).toBe(0);
    expect(mockList.calls).toBe(callsAtBlur);
  });

  it("3: closing Changes (it unmounts) ends a jump", async () => {
    mockList.defer = true;
    const ref = await jumpTo("notes.md");
    const callsAtUnmount = mockList.calls;
    await act(async () => ref.goBack());
    expect(ref.getCurrentRoute()?.name).toBe("Thread");
    await act(async () => mockList.flush());
    await wait(300);
    expect(mockList.offset).toBe(0);
    expect(mockList.calls).toBe(callsAtUnmount);
  });

  it("3: the jump's own diffs arriving don't end it", async () => {
    // notes.md's diff is requested by the jump and lands while it runs.
    await jumpTo("notes.md");
    await wait(800);
    const header = mockList.keys.indexOf("f:notes.md");
    expect(mockList.offset).toBe(mockList.position(header));
  });

  it("4: a jump that can't reach its file says so", async () => {
    mockList.stuck = true;
    await jumpTo("notes.md");
    await wait(6_300);
    expect(screen.getByTestId("changes.jumpNotice")).toHaveTextContent(/Couldn't reach notes.md/);
  }, 15_000);

  it("4: a drag-cancelled jump shows no notice", async () => {
    mockList.stuck = true;
    await jumpTo("notes.md");
    const list = screen.getByTestId("changes.list");
    await act(async () => (list.props.onScrollBeginDrag as () => void)());
    await wait(6_300);
    expect(screen.queryByTestId("changes.jumpNotice")).toBeNull();
  }, 15_000);

  /** Six files: three prefetched, two big ones, then the target. */
  const BIG = (path: string, lines = 60) => ({
    path,
    diff: `@@ -0,0 +1,${lines} @@\n${Array.from({ length: lines }, (_, at) => `+line ${at}`).join("\n")}\n`,
    binary: false,
  });
  const SIX = [
    ...FILES,
    file("gen/a.ts", { kind: "untracked", additions: 60, deletions: 0 }),
    file("gen/b.ts", { kind: "untracked", additions: 60, deletions: 0 }),
    file("tsconfig.json"),
  ];
  function withSix(run: () => Promise<void>) {
    return async () => {
      DIFFS["gen/a.ts"] = BIG("gen/a.ts");
      DIFFS["gen/b.ts"] = BIG("gen/b.ts");
      DIFFS["tsconfig.json"] = {
        path: "tsconfig.json",
        diff: "@@ -1 +1 @@\n-a\n+b\n",
        binary: false,
      };
      try {
        await run();
      } finally {
        delete DIFFS["gen/a.ts"];
        delete DIFFS["gen/b.ts"];
        delete DIFFS["tsconfig.json"];
      }
    };
  }
  async function jumpToLast() {
    const ref = await open();
    await env.thread(SUMMARY());
    await env.workspace(state(SIX));
    await settleAll();
    const before = diffReads().length;
    await act(async () => ref.navigate("ChangesFiles", { machine: MACHINE, thread: THREAD }));
    await act(async () => fireEvent.press(screen.getByTestId("changesFiles.file.tsconfig.json")));
    await wait(1_000);
    return { ref, before };
  }

  it(
    "loads only the target and its neighbours, not every file above it",
    withSix(async () => {
      const { before } = await jumpToLast();
      const reads = diffReads().slice(before);
      expect(reads).toContain("tsconfig.json");
      expect(reads).toContain("gen/b.ts");
      expect(reads).not.toContain("gen/a.ts");
      const header = mockList.keys.indexOf("f:tsconfig.json");
      expect(mockList.offset).toBe(mockList.position(header));
    }),
  );

  it(
    "keeps the target in view when diffs above it load after it landed",
    withSix(async () => {
      await jumpToLast();
      const feed = workspaceFeed(env.data, MACHINE, THREAD);
      const landedAt = mockList.keys.indexOf("f:tsconfig.json");
      await act(async () => feed.requestDiff("gen/a.ts"));
      await settleAll();
      const header = mockList.keys.indexOf("f:tsconfig.json");
      expect(header).toBeGreaterThan(landedAt + 50);
      expect(mockList.offset).toBe(mockList.position(header));
    }),
  );

  it(
    "lands on the target in an over-budget changeset whose diffs are evicted",
    withSix(async () => {
      // Room for about one big diff: loading neighbours evicts earlier ones, collapsing rows above.
      workspaceFeed(env.data, MACHINE, THREAD, { diffBudget: 700 });
      const { before } = await jumpToLast();
      // Evicted files aren't fetched again just to finish the jump.
      expect(diffReads().slice(before)).not.toContain("gen/a.ts");
      const feed = workspaceFeed(env.data, MACHINE, THREAD);
      const loaded = [...feed.diffs.get()].filter(([, entry]) => entry.state === "loaded").length;
      expect(loaded).toBeLessThan(SIX.length);
      const header = mockList.keys.indexOf("f:tsconfig.json");
      expect(mockList.offset).toBe(mockList.position(header));
      expect(screen.queryByTestId("changes.jumpNotice")).toBeNull();
    }),
  );

  it("shows the timeout notice over the list, not in its scrolled-away header", async () => {
    mockList.stuck = true;
    await jumpTo("notes.md");
    await wait(6_300);
    expect(screen.getByTestId("changes.jumpNotice")).toBeTruthy();
    expect(
      within(screen.getByTestId("changes.list")).queryByTestId("changes.jumpNotice"),
    ).toBeNull();
  }, 15_000);

  /** Four extra files: three requests go out at once, so a fourth waits in the queue. */
  async function queueOne(run: (feed: WorkspaceFeed) => void) {
    const feed = workspaceFeed(env.data, MACHINE, THREAD);
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state([...FILES, file("x1"), file("x2"), file("x3"), file("x4")]));
    await settleAll();
    const before = diffReads().length;
    await act(async () => {
      for (const path of ["x1", "x2", "x3"]) feed.requestDiff(path);
      run(feed);
    });
    await settleAll();
    return { feed, reads: diffReads().slice(before) };
  }

  it("drops the diff requests a cancelled jump hadn't sent yet", async () => {
    const jump = {};
    const { feed, reads } = await queueOne((feed) => {
      feed.requestDiff("x4", false, jump);
      feed.cancelDiffs(["x4"], jump);
    });
    expect(reads).not.toContain("x4");
    expect(feed.diffs.get().has("x4")).toBe(false);
  });

  it("keeps a lazy request a cancelled jump had joined", async () => {
    const jump = {};
    const { feed, reads } = await queueOne((feed) => {
      feed.requestDiff("x4", false, LAZY);
      feed.requestDiff("x4", false, jump);
      feed.cancelDiffs(["x4"], jump);
    });
    // Sent and answered (the fixture has no diff for x4, so it settles as an error).
    expect(reads).toContain("x4");
    expect(feed.diffs.get().get("x4")?.state).not.toBe("loading");
  });

  it("keeps a jump's request a lazy load joined after the jump is cancelled", async () => {
    const jump = {};
    const { feed, reads } = await queueOne((feed) => {
      feed.requestDiff("x4", false, jump);
      feed.requestDiff("x4", false, LAZY);
      feed.cancelDiffs(["x4"], jump);
    });
    // Sent and answered (the fixture has no diff for x4, so it settles as an error).
    expect(reads).toContain("x4");
    expect(feed.diffs.get().get("x4")?.state).not.toBe("loading");
  });

  it(
    "keeps a landed jump's anchor until the user drags",
    withSix(async () => {
      await jumpToLast();
      expect(mockList.anchored("f:tsconfig.json")).toBe(true);
      const list = screen.getByTestId("changes.list");
      await act(async () => (list.props.onScrollBeginDrag as () => void)());
      expect(mockList.anchored("f:tsconfig.json")).toBe(false);
      // Released: a diff loading above now moves the rows, not the scroll.
      const offset = mockList.offset;
      await act(async () => workspaceFeed(env.data, MACHINE, THREAD).requestDiff("gen/a.ts"));
      await settleAll();
      expect(mockList.offset).toBe(offset);
    }),
  );

  it(
    "releases the anchor when a jump times out",
    withSix(async () => {
      mockList.stuck = true;
      await jumpToLast();
      expect(mockList.anchored("f:tsconfig.json")).toBe(true);
      await wait(5_500);
      expect(screen.getByTestId("changes.jumpNotice")).toBeTruthy();
      expect(mockList.anchored("f:tsconfig.json")).toBe(false);
      const offset = mockList.offset;
      await act(async () => workspaceFeed(env.data, MACHINE, THREAD).requestDiff("gen/a.ts"));
      await settleAll();
      expect(mockList.offset).toBe(offset);
    }),
    15_000,
  );

  it(
    "releases the anchor when the file leaves the list mid-jump",
    withSix(async () => {
      mockList.stuck = true;
      await jumpToLast();
      expect(mockList.anchored("f:tsconfig.json")).toBe(true);
      await env.workspace(state(SIX.slice(0, -1), { content_id: "c2" }));
      await wait(300);
      expect(mockList.anchored("f:tsconfig.json")).toBe(false);
      expect(screen.queryByTestId("changes.jumpNotice")).toBeNull();
    }),
  );
});

describe("render cap and inert text", () => {
  it("shows the over-cap notice with size and line count instead of rendering", async () => {
    const huge = `@@ -0,0 +1,10001 @@\n${"+line\n".repeat(10_001)}`;
    env.reads.set("workspace.diff", () => ({
      result: { command: "workspace.diff", result: { path: "big.txt", diff: huge, binary: false } },
    }));
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state([file("big.txt", { additions: 10_001, deletions: 0 })]));
    await settleAll();
    expect(screen.getByText("Too large to render on phone")).toBeTruthy();
    expect(screen.getByText(/10,002 lines/)).toBeTruthy();
    expect(screen.queryByTestId("changes.line.big.txt.1")).toBeNull();
  });

  it("shows links and HTML in a diff as text and opens nothing", async () => {
    const hostile =
      "@@ -0,0 +1,2 @@\n+<script>alert(1)</script>\n+see https://evil.example/x and javascript:alert(1)\n";
    env.reads.set("workspace.diff", () => ({
      result: {
        command: "workspace.diff",
        result: { path: "x.html", diff: hostile, binary: false },
      },
    }));
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state([file("x.html", { additions: 2, deletions: 0 })]));
    await settleAll();
    expect(screen.getByText("<script>alert(1)</script>", { exact: false })).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId("changes.line.x.html.2")));
    expect(openURL).not.toHaveBeenCalled();
    expect(admittedNames()).toEqual([]);
  });

  it("offers no actions the server does not support", async () => {
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    for (const unsupported of [
      /revert/i,
      /discard/i,
      /\bstage\b/i,
      /unstage/i,
      /stash/i,
      /amend/i,
      /checkout/i,
      /switch branch/i,
    ])
      expect(screen.queryByText(unsupported)).toBeNull();
  });
});

describe("context from the diff", () => {
  const draftText = () =>
    env.data
      .draft(MACHINE, { kind: "thread", threadId: THREAD, bindingId: "binding-1", childId: null })
      .state.peek()?.text ?? "";

  it("adds a hunk to the thread's draft as a review chip and sends nothing", async () => {
    const ref = await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await act(async () => fireEvent.press(screen.getByTestId("changes.hunk.src/app.ts.1")));
    await settleAll();
    const [chip] = parseContextReferences(draftText());
    expect(chip!.reference).toMatchObject({
      kind: "review",
      label: "Diff · src/app.ts",
      source: {
        machineId: MACHINE,
        threadId: THREAD,
        path: "src/app.ts",
        lineStart: 1,
        lineEnd: 3,
      },
      text: "File: src/app.ts\n@@ -1,3 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n const c = 4;",
    });
    expect(ref.getCurrentRoute()?.name).toBe("Thread");
    expect(admittedNames()).toEqual([]);
  });

  it("adds only the selected lines", async () => {
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await act(async () => fireEvent.press(screen.getByTestId("changes.line.src/app.ts.3")));
    await act(async () => fireEvent.press(screen.getByTestId("changes.line.src/app.ts.4")));
    expect(screen.getByTestId("changes.selection")).toHaveTextContent(/2 lines of app.ts/);
    await act(async () => fireEvent.press(screen.getByTestId("changes.selection.add")));
    await settleAll();
    const [chip] = parseContextReferences(draftText());
    expect(chip!.reference.text).toBe("-const b = 2;\n+const b = 3;");
    expect(chip!.reference.source).toMatchObject({ path: "src/app.ts", lineStart: 2, lineEnd: 2 });
    expect(admittedNames()).toEqual([]);
  });
});

describe("commit", () => {
  it("confirms with the machine, thread, staging rule and disclosure, then commits once with no push", async () => {
    env.dispatches.set("workspace.commit", () => ({ result: { command: "workspace.commit" } }));
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await chooseGit("commit");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.title).toBe("Commit on Studio?");
    expect(alerts[0]!.message).toContain("Thread: Fix the counter");
    expect(alerts[0]!.message).toContain("Branch: feature");
    expect(alerts[0]!.message).toContain("only those are committed");
    expect(alerts[0]!.message).toContain("AI-generated message; does not push.");
    expect(admittedNames()).toEqual([]);
    await press(alerts[0]!, "Commit");
    expect(admittedNames()).toEqual(["workspace.commit"]);
    expect(screen.getByText("Committed 0123456 to feature")).toBeTruthy();
    expect(String(env.admitted()[0]!.expected)).toBe("4");
    expect(env.admitted().some((entry) => entry.command.command === "workspace.git_action")).toBe(
      false,
    );
  });

  it("shows commit.changed as a conflict and offers to commit again", async () => {
    env.dispatches.set("workspace.commit", () => ({
      error: {
        class: "conflict",
        code: "commit.changed",
        message:
          "The branch or staged changes changed while the commit message was written. Commit again.",
      },
    }));
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await chooseGit("commit");
    await press(alerts[0]!, "Commit");
    expect(
      screen.getByText("Didn't commit: the changes moved while the message was written"),
    ).toBeTruthy();
    expect(screen.getByTestId("changes.commitAgain")).toBeTruthy();
    expect(screen.queryByText(/^Committed/)).toBeNull();
  });

  it("is unavailable while the agent's turn runs", async () => {
    await open();
    await env.thread(SUMMARY({ activity: "running" }));
    await env.workspace(state(FILES));
    await settleAll();
    expect(gitDisabled("commit")).toBe(true);
    expect(gitItem("commit").subtitle).toBe("Wait for the agent to finish its turn.");
  });

  it("is chosen from the header's Git menu, which shows the branch first", async () => {
    const ref = await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    // T3's review header: no action bar above the diff, one menu in the header.
    expect(screen.queryByText("Commit")).toBeNull();
    const items = screen.getByTestId("changes.git").props.actions as GitItem[];
    expect(items.map((item) => item.id)).toEqual(["branch", "commit", "push", "review"]);
    expect(gitItem("branch")).toMatchObject({
      title: "feature",
      subtitle: "↑2 ↓0 · origin/feature",
      attributes: { disabled: true },
    });
    expect(gitItem("commit").subtitle).toBe("Commit locally; does not push");
    // The branch entry is information: choosing it does nothing.
    await chooseGit("branch");
    expect(alerts).toHaveLength(0);
    await chooseGit("review");
    expect(ref.getCurrentRoute()?.name).toBe("CreateReview");
  });

  it("names a running commit in its entry, which stays disabled", () => {
    const busy = "Another Git action is running.";
    const items = gitMenuItems({ commit: busy, push: busy, review: busy }, git(), {
      kind: "commit",
      status: "running",
      label: "Committing on Studio",
      detail: null,
      commandId: null,
      next: null,
      startedMs: 0,
    });
    const entry = (id: string) => items.find((item) => item.id === id)!;
    expect(entry("commit")).toMatchObject({ subtitle: "Committing on Studio", disabled: true });
    // The others are held by the same running action and say so.
    expect(entry("push")).toMatchObject({ subtitle: busy, disabled: true });
  });
});

describe("push", () => {
  it("confirms the remote, branch and machine and sends the revisions it showed", async () => {
    env.dispatches.set("workspace.git_action", () => ({
      result: { command: "workspace.git_action", result: { state: git({ ahead: 0 }) } },
    }));
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await chooseGit("push");
    expect(alerts[0]!.title).toBe("Push feature to origin/feature?");
    expect(alerts[0]!.message).toContain("Machine: Studio");
    expect(alerts[0]!.message).toContain("ssh://git@git.example.com/team/app.git");
    expect(alerts[0]!.message).toContain("Sends 2 commits to origin/feature.");
    expect(admittedNames()).toEqual([]);
    await press(alerts[0]!, "Push");
    const [push] = env.admitted();
    expect(push!.command).toEqual({
      command: "workspace.git_action",
      thread_id: THREAD,
      request: {
        action: "push",
        remote: "origin",
        expected_branch: "feature",
        expected_remote_url: "ssh://git@git.example.com/team/app.git",
        expected_upstream: "origin/feature",
      },
    });
    expect(String(push!.expected)).toBe("4");
    expect(screen.getByText("Pushed feature to origin/feature")).toBeTruthy();
  });

  it("fails closed when the server's state moved since the confirmation", async () => {
    env.dispatches.set("workspace.git_action", () => ({
      error: {
        class: "conflict",
        code: "git.changed",
        message: "The branch changed. Refresh and try again.",
      },
    }));
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await chooseGit("push");
    await press(alerts[0]!, "Push");
    expect(
      screen.getByText("Push failed: The branch changed. Refresh and try again."),
    ).toBeTruthy();
    expect(screen.queryByText(/^Pushed/)).toBeNull();
  });
});

describe("offline", () => {
  it("shows the saved copy with every mutation disabled and queues nothing", async () => {
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    await act(() => workspaceFeed(env.data, MACHINE, THREAD).flush());
    screen.unmount();
    const storage = env.storage;
    await env.stop();
    env = await startData(storage, { online: false });
    await open();
    await settleAll();
    expect(screen.getByTestId("changes.offline")).toBeTruthy();
    expect(screen.getByTestId("changes.totals")).toHaveTextContent(/^3 files/);
    expect(screen.getByTestId("changes.saved")).toBeTruthy();
    for (const id of ["commit", "push", "review"]) expect(gitDisabled(id)).toBe(true);
    expect(gitItem("commit").subtitle).toBe("Studio is offline.");
    expect(
      env.double.opens.some(
        (entry) => (entry.request as { stream: string }).stream === "workspace",
      ),
    ).toBe(false);
    expect(admittedNames()).toEqual([]);
  });

  it("disables mutations the moment the machine drops", async () => {
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES));
    await settleAll();
    expect(gitDisabled("commit")).toBe(false);
    await env.setOnline(false);
    expect(gitDisabled("commit")).toBe(true);
    expect(gitDisabled("push")).toBe(true);
  });
});

describe("linked reviews", () => {
  const MR: ChangeRequest = {
    base_branch: "main",
    checks: "failing",
    draft: true,
    forge: "gitlab",
    head_branch: "feature",
    host: "git.example.com",
    link: "branch",
    number: 15,
    repository: "team/app",
    state: "open",
    synced_ms: 1_760_000_000_000,
    title: "Fix the counter",
    url: "https://git.example.com/team/app/-/merge_requests/15",
  };

  it("shows state and checks, refreshes and unlinks at the revision shown", async () => {
    env.dispatches.set("threads.refresh_remote", () => ({
      result: { command: "threads.refresh_remote", result: SUMMARY({ changes: [MR] }) },
    }));
    env.dispatches.set("threads.unlink_change", () => ({
      result: { command: "threads.unlink_change", result: SUMMARY() },
    }));
    await open();
    await env.thread(SUMMARY({ changes: [MR] }));
    await env.workspace(state(FILES));
    await settleAll();
    expect(screen.getByLabelText("Checks failed on MR !15")).toBeTruthy();
    const menu = screen.getByTestId("changes.review.15");
    const select = menu.props.onPressAction as (event: { nativeEvent: { event: string } }) => void;
    await act(async () => select({ nativeEvent: { event: "open" } }));
    expect(openURL).toHaveBeenCalledWith(MR.url);
    await act(async () => {
      select({ nativeEvent: { event: "refresh" } });
    });
    await settleAll();
    expect(admittedNames()).toEqual(["threads.refresh_remote"]);
    await act(async () => select({ nativeEvent: { event: "unlink" } }));
    expect(alerts.at(-1)!.title).toBe("Unlink MR !15?");
    await press(alerts.at(-1)!, "Unlink");
    const unlink = env.admitted().at(-1)!;
    expect(unlink.command).toEqual({
      command: "threads.unlink_change",
      thread_id: THREAD,
      forge: "gitlab",
      host: "git.example.com",
      repository: "team/app",
      number: 15,
    });
    expect(String(unlink.expected)).toBe("4");
    expect(screen.getByText("Unlinked MR !15")).toBeTruthy();
  });

  describe("in Tasks", () => {
    const IDENTITY = git().remotes[0]!.identity!;
    /** The thread's project (`threadSummary`'s `p1`), a Tasks project for team/app. */
    const project = (repository: RepositoryIdentity = IDENTITY) =>
      ({
        id: "p1",
        name: "app",
        path: "/work/app",
        is_git: true,
        default_branch: "main",
        revision: 1,
        repository,
      }) as Project;
    const HANDLE: ForgeResourceHandle = {
      origin: "https://git.example.com",
      account: "acct-1",
      repository: { provider: "gitlab", project_id: "42" },
      kind: "review",
      web_url: MR.url,
      resource: { type: "gitlab", id: "review-15", number: "15" },
    };

    /** The machine's `forge.resources resolve_review` answer for `handle`. */
    function resolves(handle: ForgeResourceHandle, headSha: string | null = HEAD) {
      env.reads.set("forge.resources", () => ({
        result: {
          command: "forge.resources",
          result: {
            link: "forge-link-1",
            snapshot: {
              fetched_ms: 1_760_000_000_000,
              freshness: { state: "fresh", checked_ms: 1_760_000_000_000 },
              validators: {},
              resource: {
                handle,
                data: {
                  kind: "review",
                  data: {
                    created_ms: 1_760_000_000_000,
                    updated_ms: 1_760_000_000_000,
                    draft: true,
                    head_ref: "feature",
                    head_sha: headSha,
                    target_ref: "main",
                    title: MR.title,
                    extension: {
                      provider: "gitlab",
                      data: {
                        blocking_discussions_resolved: true,
                        detailed_merge_status: "mergeable",
                        merge_when_pipeline_succeeds: false,
                        state: "opened",
                      },
                    },
                  },
                },
              },
            },
          },
        } as UiCommandResult,
      }));
    }

    /** Changes for a thread linked to MR !15, on a machine that offers Tasks with `listed` on it. */
    async function openWithTasks(listed: Project) {
      const reads = env.reads;
      await env.stop();
      const storage = new TestStorage();
      stores.push(storage);
      env = await startData(storage, { features: TASKS_FEATURES });
      for (const [name, answer] of reads) env.reads.set(name, answer);
      const ref = await open();
      await env.thread(SUMMARY({ changes: [MR] }));
      await env.workspace(state(FILES));
      await settleAll();
      await act(async () => {
        env.double.send(
          env.double.latest("shell"),
          "shell",
          [
            facadeOrder({
              type: "snapshot",
              reason: "initial",
              position: 1,
              projects: [listed],
              threads: [],
            } as const),
          ],
          1,
        );
      });
      await settleAll();
      return ref;
    }

    // The mocked MenuView (above) carries the menu's actions and handler as props.
    const menu = () => screen.getByTestId("changes.review.15");
    function menuIds(): string[] {
      const actions: readonly { readonly id: string }[] = menu().props.actions;
      return actions.map((action) => action.id);
    }
    async function choose(id: string) {
      const select: (event: { nativeEvent: { event: string } }) => void =
        menu().props.onPressAction;
      await act(async () => select({ nativeEvent: { event: id } }));
      await settleAll();
    }
    const resolveReads = () =>
      env.read().filter((command) => command.command === "forge.resources");
    /** The params a probe route was opened with (it renders them as JSON). */
    function params(route: string): Record<string, string> {
      return JSON.parse(String(screen.getByTestId(`probe.${route}`).props.children));
    }

    it("opens a known project's review in Tasks Review and its checks in Tasks CI", async () => {
      resolves(HANDLE);
      const ref = await openWithTasks(project());
      expect(menuIds()).toEqual(["open", "checks", "web", "refresh", "unlink"]);

      await choose("open");
      expect(resolveReads()).toEqual([
        {
          command: "forge.resources",
          thread_id: THREAD,
          request: { action: "resolve_review", number: "15" },
        },
      ]);
      expect(ref.getCurrentRoute()?.name).toBe("TaskReview");
      const review = params("TaskReview");
      expect(review).toMatchObject({ machine: MACHINE, project: "p1", number: "15" });
      expect(handleParam(review.handle)).toEqual(HANDLE);

      await act(async () => ref.goBack());
      await settleAll();
      await choose("checks");
      expect(ref.getCurrentRoute()?.name).toBe("TaskCi");
      const ci = params("TaskCi");
      expect(ci).toMatchObject({ machine: MACHINE, project: "p1", sha: HEAD, ref: "feature" });
      expect(handleParam(ci.review)).toEqual(HANDLE);

      await act(async () => ref.goBack());
      await settleAll();
      await choose("web");
      expect(openURL).toHaveBeenCalledWith(MR.url);
      expect(alerts).toEqual([]);
    });

    it("opens the web page for a review in a repository Tasks doesn't read", async () => {
      resolves(HANDLE);
      // The thread's project is a fork; the review targets its upstream.
      const ref = await openWithTasks(
        project({
          ...IDENTITY,
          key: "git.example.com/me/app",
          path: "me/app",
          stable: { provider: "gitlab", project_id: "77" },
        }),
      );
      expect(menuIds()).toEqual(["open", "refresh", "unlink"]);
      await choose("open");
      expect(openURL).toHaveBeenCalledWith(MR.url);
      expect(resolveReads()).toEqual([]);
      expect(ref.getCurrentRoute()?.name).toBe("Changes");
    });

    it("opens nothing when the machine resolves another review or repository", async () => {
      const ref = await openWithTasks(project());
      resolves({ ...HANDLE, web_url: "https://git.example.com/team/app/-/merge_requests/16" });
      await choose("open");
      resolves({ ...HANDLE, repository: { provider: "gitlab", project_id: "43" } });
      await choose("checks");
      expect(alerts.map(({ title, message }) => [title, message])).toEqual([
        ["Couldn't open the review", NOT_THIS_REVIEW],
        ["Couldn't open its CI", NOT_THIS_REVIEW],
      ]);
      expect(ref.getCurrentRoute()?.name).toBe("Changes");
      expect(openURL).not.toHaveBeenCalled();
    });

    it("says so when the forge reported no head commit for the CI", async () => {
      resolves(HANDLE, null);
      const ref = await openWithTasks(project());
      await choose("checks");
      expect(alerts.map(({ title, message }) => [title, message])).toEqual([
        ["Couldn't open its CI", NO_HEAD],
      ]);
      expect(ref.getCurrentRoute()?.name).toBe("Changes");
    });

    /** The menu items the native menu shows disabled. */
    function disabledIds(): string[] {
      const actions: readonly {
        readonly id: string;
        readonly attributes?: { disabled?: boolean };
      }[] = menu().props.actions;
      return actions.filter((action) => action.attributes?.disabled).map((action) => action.id);
    }

    it("keeps a known review's Tasks items, disabled, while the machine is away", async () => {
      resolves(HANDLE);
      const ref = await openWithTasks(project());
      expect(disabledIds()).toEqual([]);
      // The data layer publishes no features for a machine that isn't connected.
      await env.setOnline(false);
      await settleAll();
      expect(menuIds()).toEqual(["open", "checks", "web", "refresh", "unlink"]);
      expect(disabledIds()).toEqual(["open", "checks", "refresh", "unlink"]);
      // Open stays a Tasks action (never silently the web page), and does nothing offline.
      await choose("open");
      await choose("checks");
      expect(resolveReads()).toEqual([]);
      expect(openURL).not.toHaveBeenCalled();
      expect(ref.getCurrentRoute()?.name).toBe("Changes");
      await choose("web");
      expect(openURL).toHaveBeenCalledWith(MR.url);
      // Back online, the same review opens in Tasks.
      await env.setOnline(true);
      await settleAll();
      expect(disabledIds()).toEqual([]);
      await choose("open");
      expect(ref.getCurrentRoute()?.name).toBe("TaskReview");
    });

    it("opens one review for taps made while the first is still resolving", async () => {
      resolves(HANDLE);
      const ref = await openWithTasks(project());
      const gate = Promise.withResolvers<void>();
      const call = env.double.native.call;
      let asked = 0;
      env.double.native.call = async (machine, json) => {
        if (json.includes('"forge.resources"')) {
          asked++;
          await gate.promise;
        }
        return call(machine, json);
      };
      // Taps that land before React re-renders the menu with its items disabled.
      const select: (event: { nativeEvent: { event: string } }) => void =
        menu().props.onPressAction;
      await act(async () => {
        select({ nativeEvent: { event: "open" } });
        select({ nativeEvent: { event: "open" } });
        select({ nativeEvent: { event: "checks" } });
      });
      await settleAll();
      expect(asked).toBe(1);
      // And a tap on the re-rendered menu, whose in-app items are now disabled.
      await choose("open");
      expect(asked).toBe(1);
      expect(screen.getByLabelText("Opening MR !15")).toBeTruthy();
      expect(disabledIds()).toEqual(["open", "checks"]);
      await act(async () => gate.resolve());
      await settleAll();
      expect(resolveReads()).toHaveLength(1);
      expect(ref.getCurrentRoute()?.name).toBe("TaskReview");
      expect(ref.getRootState()?.routes.map((route) => route.name)).toEqual([
        "Thread",
        "Changes",
        "TaskReview",
      ]);
      await act(async () => ref.goBack());
      await settleAll();
      expect(disabledIds()).toEqual([]);
      expect(screen.getByLabelText("Checks failed on MR !15")).toBeTruthy();
    });
  });
});

describe("create review", () => {
  const TARGET = git().remotes[0]!.identity!;
  const READY_ACCOUNT = {
    id: "acct-1",
    authorization_generation: "3",
    state: "ready",
    login: "dev",
    origin: "https://git.example.com",
    installations: [],
    scopes: [],
    user_id: "1",
    verified_ms: "1",
  };

  async function openReview() {
    env.reads.set("forge", () => ({
      result: {
        command: "forge",
        result: {
          op: "cache_context",
          result: {
            account: "acct-1",
            authorization_generation: 3,
            origin_revision: 1,
            repository: { origin: TARGET.origin!, id: TARGET.stable! },
          },
        },
      } as never,
    }));
    env.reads.set("workspace.refresh_git", () => ({
      result: { command: "workspace.refresh_git", result: git({ target: TARGET }) },
    }));
    const ref = await open();
    await env.thread(SUMMARY());
    await env.workspace(state(FILES, { git: git({ target: TARGET }) }));
    await act(async () => ref.navigate("CreateReview", { machine: MACHINE, thread: THREAD }));
    await act(async () => {
      env.double.send(env.double.latest("server"), "server" as "thread", [
        {
          server_id: env.double.serverId,
          forges: [
            {
              origin: { id: "https://git.example.com", provider: "gitlab" },
              accounts: [READY_ACCOUNT],
            },
          ],
        } as never,
      ]);
    });
    await settleAll();
    return ref;
  }

  it("requests approval for a draft review and claims nothing until it is decided", async () => {
    env.dispatches.set("workspace.git_action", () => ({
      result: {
        command: "workspace.git_action",
        result: {
          state: git({ target: TARGET }),
          approval: { approval: {}, operation: {} } as never,
        },
      },
    }));
    const ref = await openReview();
    expect(screen.getByTestId("createReview.title").props.value).toBe("Fix the counter");
    expect(screen.getByTestId("createReview.base").props.value).toBe("main");
    expect(screen.getByTestId("createReview.draft").props.value).toBe(true);
    expect(screen.getByTestId("createReview.publish").props.value).toBe(false);
    await act(async () => fireEvent.press(screen.getByTestId("createReview.submit")));
    await settleAll();
    const [request] = env.admitted();
    expect(request!.command).toEqual({
      command: "workspace.git_action",
      thread_id: THREAD,
      request: {
        action: "create_change",
        remote: "origin",
        target: TARGET,
        base: "main",
        title: "Fix the counter",
        body: "",
        draft: true,
        publish: false,
        expected_branch: "feature",
        expected_remote_url: "ssh://git@git.example.com/team/app.git",
        expected_upstream: "origin/feature",
      },
    });
    expect(ref.getCurrentRoute()?.name).toBe("Thread");
    expect(workspaceFeed(env.data, MACHINE, THREAD).action.get()).toMatchObject({
      status: "waiting",
      label: "Waiting for approval to open the merge request",
    });
  });

  it("reports an unprepared approval as not requested, never as created", async () => {
    env.dispatches.set("workspace.git_action", () => ({
      result: { command: "workspace.git_action", result: { state: git({ target: TARGET }) } },
    }));
    const ref = await openReview();
    await act(async () => fireEvent.press(screen.getByTestId("createReview.submit")));
    await settleAll();
    expect(ref.getCurrentRoute()?.name).toBe("CreateReview");
    expect(screen.getByTestId("createReview.error")).toBeTruthy();
    expect(screen.queryByText(/^(Created|Opened)/)).toBeNull();
  });
});

describe("regressions", () => {
  const expired = () => {
    env.double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "result_expired", succeeded: true } });
    return {
      error: {
        class: "conflict",
        code: "command.result_expired",
        message: "It finished, but its result is no longer available.",
      },
    } as const;
  };

  async function ready(summary = SUMMARY(), workspace = state(FILES)) {
    const ref = await open();
    await env.thread(summary);
    await env.workspace(workspace);
    await settleAll();
    return ref;
  }

  it("P1: commits at the revision the confirmation showed, and a thread that moved is refused", async () => {
    env.dispatches.set("workspace.commit", (_command, expected) =>
      String(expected) === "5"
        ? { result: { command: "workspace.commit" } }
        : {
            error: {
              class: "conflict",
              code: "revision.stale",
              message: "The thread changed. Review and try again.",
            },
          },
    );
    await ready();
    await chooseGit("commit");
    // The thread moves while the confirmation is open.
    await env.thread(threadSummary(THREAD, 5, { title: "Fix the counter" }));
    await press(alerts[0]!, "Commit");
    expect(String(env.admitted()[0]!.expected)).toBe("4");
    expect(
      screen.getByText("Commit failed: The thread changed. Review and try again."),
    ).toBeTruthy();
    expect(screen.queryByText(/^Committed/)).toBeNull();
  });

  it("(a) a push whose result expired is unknown, never pushed", async () => {
    env.dispatches.set("workspace.git_action", expired);
    await ready();
    await chooseGit("push");
    await press(alerts[0]!, "Push");
    expect(screen.getByText("Push outcome unknown")).toBeTruthy();
    expect(screen.queryByText(/^Pushed/)).toBeNull();
  });

  it("(a) a review whose result expired claims no waiting approval", async () => {
    env.dispatches.set("workspace.git_action", expired);
    const target = git().remotes[0]!.identity!;
    await ready(SUMMARY(), state(FILES, { git: git({ target }) }));
    const feed = workspaceFeed(env.data, MACHINE, THREAD);
    let outcome: { prepared: boolean; error: string | null } | null = null;
    await act(async () => {
      outcome = await requestReview(
        feed,
        {
          title: "t",
          body: "",
          base: "main",
          draft: true,
          publish: false,
          head: { name: "origin", push_url: "u" },
          target,
          branch: "feature",
          upstream: "origin/feature",
        },
        SUMMARY(),
      );
    });
    expect(outcome).toEqual({ prepared: false, error: "Review request outcome unknown" });
    expect(feed.action.get()?.status).toBe("unknown");
  });

  it("(b) names the branch the server pushes to and no count when the upstream differs", async () => {
    await ready(SUMMARY(), state(FILES, { git: git({ upstream: "origin/main" }) }));
    await chooseGit("push");
    expect(alerts[0]!.title).toBe("Push feature to origin/feature?");
    expect(alerts[0]!.message).toContain("feature tracks origin/main");
    expect(alerts[0]!.message).not.toContain("Sends");
  });

  it("(c) offline marks keep the saved workspace, and clearing the last mark is saved", async () => {
    await ready();
    const feed = workspaceFeed(env.data, MACHINE, THREAD);
    await act(() => feed.flush());
    await env.setOnline(false);
    await act(async () => fireEvent.press(screen.getByTestId("changes.file.src/app.ts.viewed")));
    await act(() => feed.flush());
    const saved = await env.data.snapshots.get<{ workspace: WorkspaceState }>(
      MACHINE,
      `changes/${THREAD}`,
    );
    expect(saved!.value.workspace.changes).toHaveLength(3);
    await act(async () => fireEvent.press(screen.getByTestId("changes.file.src/app.ts.viewed")));
    await act(() => feed.flush());
    const marks = await env.data.snapshots.get<{ viewed: Record<string, unknown> }>(
      MACHINE,
      `changes.viewed/${THREAD}`,
    );
    expect(marks!.value.viewed).toEqual({});
  });

  it("(d) a live update between selecting and inserting clears the selection", async () => {
    await ready();
    await act(async () => fireEvent.press(screen.getByTestId("changes.line.src/app.ts.3")));
    expect(screen.getByTestId("changes.selection")).toBeTruthy();
    DIFFS["src/app.ts"] = {
      path: "src/app.ts",
      diff: APP_DIFF.replace("const b = 3;", "const b = 9;"),
      binary: false,
    };
    try {
      await env.workspace(state(FILES, { content_id: "c2" }));
      await settleAll();
      expect(screen.queryByTestId("changes.selection")).toBeNull();
      expect(admittedNames()).toEqual([]);
    } finally {
      DIFFS["src/app.ts"] = { path: "src/app.ts", diff: APP_DIFF, binary: false };
    }
  });

  it("(e) a mark made before the diff loaded takes its digest, then clears when the contents change", async () => {
    const files = [...FILES, file("late.ts")];
    DIFFS["late.ts"] = { path: "late.ts", diff: "@@ -1 +1 @@\n-a\n+b\n", binary: false };
    try {
      await ready(SUMMARY(), state(files));
      const feed = workspaceFeed(env.data, MACHINE, THREAD);
      feed.setViewed("late.ts", { stat: "modified:1:1", digest: null });
      await act(async () => feed.requestDiff("late.ts"));
      await settleAll();
      expect(feed.view.get().viewed["late.ts"]?.digest).toEqual(expect.any(String));
      DIFFS["late.ts"] = { path: "late.ts", diff: "@@ -1 +1 @@\n-a\n+c\n", binary: false };
      await env.workspace(state(files, { content_id: "c2" }));
      await settleAll();
      expect(feed.view.get().viewed["late.ts"]).toBeUndefined();
    } finally {
      delete DIFFS["late.ts"];
    }
  });

  it("(f) keeps no text of an over-cap diff and evicts past the budget", async () => {
    const huge = `@@ -0,0 +1,10001 @@\n${"+line\n".repeat(10_001)}`;
    env.reads.set("workspace.diff", (command) => {
      const path = (command as Extract<UiCommand, { command: "workspace.diff" }>).path;
      const text = path === "big.txt" ? huge : `@@ -1 +1 @@\n-${"x".repeat(60)}\n+${path}\n`;
      return { result: { command: "workspace.diff", result: { path, diff: text, binary: false } } };
    });
    await ready(SUMMARY(), state([file("big.txt"), file("a.ts"), file("b.ts")]));
    const big = workspaceFeed(env.data, MACHINE, THREAD).diffs.get().get("big.txt");
    expect(big?.state === "loaded" && big.diff.diff).toBe("");
    expect(big?.state === "loaded" && big.overCap).toEqual({
      bytes: expect.any(Number),
      lines: 10_002,
    });
    const small = new WorkspaceFeed(env.data, MACHINE, THREAD, { diffBudget: 100 });
    small.connection(true, env.double.serverId);
    const release = small.acquire();
    await settleAll();
    await env.workspace(state([file("big.txt"), file("a.ts"), file("b.ts")], { content_id: "c3" }));
    await act(async () => {
      small.requestDiff("a.ts");
      small.requestDiff("b.ts");
    });
    await settleAll();
    const loaded = [...small.diffs.get()]
      .filter(([, entry]) => entry.state === "loaded")
      .map(([path]) => path);
    expect(loaded).toHaveLength(1);
    release();
    small.dispose();
  });

  it("(f) an idle feed leaves the registry", async () => {
    const first = workspaceFeed(env.data, MACHINE, THREAD);
    const release = first.acquire();
    release();
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 3_200);
      await promise;
    });
    expect(workspaceFeed(env.data, MACHINE, THREAD)).not.toBe(first);
  });
});

describe("more regressions", () => {
  const wait = async (ms: number) => {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, ms);
      await promise;
    });
  };
  const PLAN = () => ({
    branch: "feature",
    remote: git().remotes[0]!,
    upstream: "origin/feature",
    ahead: 2,
  });

  it("1: keeps a lost push's command across the idle linger and checks its receipt without resending", async () => {
    env.dispatches.set("workspace.git_action", () => ({ lost: true }));
    const feed = workspaceFeed(env.data, MACHINE, THREAD);
    feed.connection(true, env.double.serverId);
    const release = feed.acquire();
    await act(() => push(feed, PLAN(), SUMMARY()));
    expect(feed.action.get()).toMatchObject({ status: "unknown", next: "check" });
    release();
    await wait(3_300);
    expect(workspaceFeed(env.data, MACHINE, THREAD)).toBe(feed);
    env.double.statusResult = async () =>
      JSON.stringify({ state: "uncertain", reason: { kind: "result_expired", succeeded: true } });
    await act(() => checkOutcome(feed, "Studio"));
    expect(env.double.calls.filter((call) => call.kind === "status")).toHaveLength(1);
    expect(env.admitted()).toHaveLength(1);
  });

  it("2: a feed pinned by a running action is let go once it settles with no viewers", async () => {
    const { promise: answer, resolve: answerNow } = Promise.withResolvers<string>();
    env.double.dispatchResult = () => answer;
    const feed = workspaceFeed(env.data, MACHINE, THREAD);
    feed.connection(true, env.double.serverId);
    const release = feed.acquire();
    let pushing: Promise<void> = Promise.resolve();
    await act(async () => {
      pushing = push(feed, PLAN(), SUMMARY());
    });
    release();
    await wait(3_300);
    expect(feed.action.get()?.status).toBe("running");
    expect(workspaceFeed(env.data, MACHINE, THREAD)).toBe(feed);
    answerNow(
      JSON.stringify({ command: "workspace.git_action", result: { state: git({ ahead: 0 }) } }),
    );
    await act(() => pushing);
    await settleAll();
    expect(feed.action.get()?.status).toBe("done");
    expect(workspaceFeed(env.data, MACHINE, THREAD)).not.toBe(feed);
  });

  it("3: a mark made before its diff loaded doesn't survive a same-count edit that lands first", async () => {
    const files = [...FILES, file("late.ts")];
    await open();
    await env.thread(SUMMARY());
    await env.workspace(state(files));
    await settleAll();
    const feed = workspaceFeed(env.data, MACHINE, THREAD);
    feed.setViewed("late.ts", { stat: "modified:1:1", digest: null, contentId: "c1" });
    // Same counts, new contents, before late.ts's diff was ever fetched.
    await env.workspace(state(files, { content_id: "c2" }));
    await settleAll();
    expect(feed.view.get().viewed["late.ts"]).toBeUndefined();
    // An older peer omits content_id: the read time stands in.
    await env.workspace(state(files, { content_id: null, checked_ms: 10 }));
    await settleAll();
    feed.setViewed("late.ts", {
      stat: "modified:1:1",
      digest: null,
      contentId: diffVersion(feed.view.get().workspace),
    });
    await env.workspace(state(files, { content_id: null, checked_ms: 11 }));
    await settleAll();
    expect(feed.view.get().viewed["late.ts"]).toBeUndefined();
  });
});
