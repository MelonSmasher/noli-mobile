import { createTerminalHost } from "../../../modules/noli-runtime/src/terminal";
import { activeThread, followNavigation, releaseEnded, releaseForgotten } from "./lifecycle";
import { TerminalStore } from "./store";
import { FakeTerminalServer } from "./testing/fake-server";
import { XtermSurface } from "./testing/xterm-surface";

// When the thread's terminals are released: leaving the thread, another
// thread pushed above it, its deletion or archive, forgetting the machine;
// never moving between the thread's own routes or sheets.

const route = (name: string, params?: object, state?: object) => ({
  key: name,
  name,
  params,
  state,
});
const stack = (...routes: ReturnType<typeof route>[]) =>
  ({ routes, index: routes.length - 1 }) as never;

function opened() {
  const server = new FakeTerminalServer();
  const store = new TerminalStore();
  const surfaces: XtermSurface[] = [];
  store.open("mac", "t1", {
    host: createTerminalHost(server),
    cols: 40,
    rows: 6,
    mode: "always",
    shellIntegration: true,
    surface: (cols, rows) => {
      const surface = new XtermSurface(cols, rows);
      surfaces.push(surface);
      return surface;
    },
  });
  return { store, surfaces };
}

const thread = { machine: "mac", thread: "t1" };

test("the active thread is the top-most route naming one, at any depth", () => {
  const active = { machineId: "mac", threadId: "t1" };
  expect(activeThread(stack(route("Home"), route("Thread", thread)))).toEqual(active);
  expect(activeThread(stack(route("Home")))).toBeNull();
  expect(
    activeThread(stack(route("Home"), route("Settings", undefined, stack(route("SettingsHome"))))),
  ).toBeNull();
  // A screen naming no thread keeps the one beneath it active.
  expect(
    activeThread(
      stack(
        route("Thread", thread),
        route("Settings", undefined, stack(route("SettingsHome"), route("Appearance"))),
      ),
    ),
  ).toEqual(active);
  expect(
    activeThread(stack(route("Thread", thread), route("Tasks", { machine: "mac", project: "p" }))),
  ).toEqual(active);
  // Another thread above wins, though the first is still in the stack.
  expect(
    activeThread(stack(route("Thread", thread), route("Thread", { machine: "mac", thread: "t2" }))),
  ).toEqual({ machineId: "mac", threadId: "t2" });
  // A nested navigator's routes sit above the route holding it.
  expect(
    activeThread(
      stack(
        route("Thread", thread),
        route("Sheet", thread, stack(route("Thread", { machine: "other", thread: "t1" }))),
      ),
    ),
  ).toEqual({ machineId: "other", threadId: "t1" });
  // Routes past the focused index aren't on screen.
  expect(
    activeThread({
      routes: [route("Thread", thread), route("Thread", { machine: "mac", thread: "t2" })],
      index: 0,
    } as never),
  ).toEqual(active);
});

test("moving between the thread's routes and sheets keeps its terminals; leaving releases them", () => {
  const { store, surfaces } = opened();
  followNavigation(stack(route("Home"), route("Thread", thread), route("Terminal", thread)), store);
  followNavigation(stack(route("Home"), route("Thread", thread), route("Changes", thread)), store);
  followNavigation(stack(route("Home"), route("Thread", thread), route("Agents", thread)), store);
  followNavigation(
    stack(route("Home"), route("Thread", thread), route("ChildThread", { ...thread, child: "c1" })),
    store,
  );
  followNavigation(
    stack(
      route("Home"),
      route("Thread", thread),
      route("Settings", undefined, stack(route("SettingsHome"))),
    ),
    store,
  );
  followNavigation(stack(route("Home"), route("Thread", thread)), store);
  expect(store.live?.threadId).toBe("t1");
  expect(surfaces[0]!.disposed).toBe(false);
  followNavigation(stack(route("Home")), store);
  expect(store.live).toBeNull();
  expect(surfaces[0]!.disposed).toBe(true);
});

test("another thread pushed above the terminal releases it", () => {
  const { store, surfaces } = opened();
  followNavigation(stack(route("Home"), route("Thread", thread), route("Terminal", thread)), store);
  // A deep link pushes thread t2 on top; t1's routes stay lower in the stack.
  followNavigation(
    stack(
      route("Home"),
      route("Thread", thread),
      route("Terminal", thread),
      route("Thread", { machine: "mac", thread: "t2" }),
    ),
    store,
  );
  expect(store.live).toBeNull();
  expect(surfaces[0]!.disposed).toBe(true);
});

test("a deleted or archived thread releases its terminals", () => {
  for (const ended of [
    { deleted: true, archived: false },
    { deleted: false, archived: true },
  ]) {
    const { store, surfaces } = opened();
    releaseEnded("mac", "t1", { deleted: false, archived: false }, store);
    expect(store.live).not.toBeNull();
    releaseEnded("mac", "t1", ended, store);
    expect(store.live).toBeNull();
    expect(surfaces[0]!.disposed).toBe(true);
  }
});

test("forgetting the machine releases its terminals", () => {
  const { store, surfaces } = opened();
  releaseForgotten(["mac", "other"], store);
  expect(store.live).not.toBeNull();
  releaseForgotten(["other"], store);
  expect(store.live).toBeNull();
  expect(surfaces[0]!.disposed).toBe(true);
});
