import {
  createNavigationContainerRef,
  NavigationContainer,
  type NavigationContainerRef,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert, Text } from "react-native";

import type { StatusSnapshot } from "../../../modules/noli-runtime";
import { createFacadeClient } from "../../../modules/noli-runtime/src/client";
import type { NoliRuntimeNativeModule } from "../../../modules/noli-runtime/src/native";
import { NoliTerminalNative } from "../../../modules/noli-terminal/src/native";
import { AppData, AppDataContext } from "../../data";
import type { Clock } from "../../data/observable";
import { FacadeDouble } from "../../data/testing/facade-double";
import type { Storage } from "../../storage/storage";
import { snapshot, threadSummary } from "../../storage/testing/fixtures";
import { ManualScheduler, settle, TestStorage } from "../../storage/testing/harness";
import { Providers } from "../conversation/__fixtures__/render";
import {
  INSERT_CHANGED,
  INSERT_DEADLINE_MS,
  INSERT_UNREACHABLE,
} from "../composer/useComposerPort";
import { terminalStore } from "./store";
import { TerminalScreen } from "./TerminalScreen";

/*
 * "Attach to message" on the real terminal screen over AppData on SQLite
 * (facade double for the runtime module, the native renderer's calls
 * stubbed): the reference goes in through the composer's insert, which waits
 * for the thread's binding and its saved draft.
 */

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

const MAC = "mac";
const SELECTED = "$ bun test\n12 passed";
const BOUND = {
  kind: "thread",
  threadId: "t1",
  bindingId: threadSummary("t1", 10).binding_id ?? null,
  childId: null,
} as const;
const UNBOUND = { ...BOUND, bindingId: null } as const;

const storages: TestStorage[] = [];
afterAll(() => storages.forEach((store) => store.dispose()));

beforeEach(() => {
  // The insert's deadline runs on the system clock; settle() needs real setImmediate turns.
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
  jest.spyOn(NoliTerminalNative, "create").mockReturnValue(1);
  jest.spyOn(NoliTerminalNative, "selectionText").mockReturnValue(SELECTED);
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
});

afterEach(() => {
  const live = terminalStore.live;
  if (live) terminalStore.releaseThread(live.machineId, live.threadId);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function appData(
  test: TestStorage,
  native: NoliRuntimeNativeModule,
  opened?: (s: Storage) => void,
) {
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  return new AppData({
    client: createFacadeClient(native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => {
      const storage = await test.open();
      opened?.(storage);
      return { storage, discarded: null };
    },
    clock: new TestClock(),
    randomBytes: (count) => new Uint8Array(count).fill(7),
    onError: () => undefined,
  });
}

/** The facade answering terminal commands for one PTY, `term-1`. */
function withTerminal(double: FacadeDouble): NoliRuntimeNativeModule {
  return {
    ...double.native,
    call: async (machine, json) => {
      // The client's own call envelope: every call names its command.
      const call: { readonly command: { readonly command: string } } = JSON.parse(json);
      const name = call.command.command;
      if (!name.startsWith("terminal.")) return double.native.call(machine, json);
      const result = name === "terminal.open" ? { terminal_id: "term-1", shell_mark: "m" } : null;
      return JSON.stringify({ command: name, result });
    },
  };
}

const Stack = createNativeStackNavigator();

interface AttachHarness {
  readonly data: AppData;
  readonly double: FacadeDouble;
  readonly ref: NavigationContainerRef<Record<string, object | undefined>>;
  /** Lets the saved draft's store read finish. */
  readonly release: () => void;
}

/**
 * The thread's draft was saved as "saved text" by an earlier run; this run's
 * read of it waits until `release`. The terminal screen is in front with a
 * live shell and a selection.
 */
async function terminalWithSavedDraft(): Promise<AttachHarness> {
  const test = new TestStorage();
  storages.push(test);
  const first = appData(test, new FacadeDouble().native);
  await first.start();
  await settle();
  first.draft(MAC, BOUND).setText("saved text");
  await first.flush();
  await first.stop();

  const gate = Promise.withResolvers<void>();
  const double = new FacadeDouble();
  const data = appData(test, withTerminal(double), (storage) => {
    const load = storage.drafts.load.bind(storage.drafts);
    storage.drafts.load = async (ns, key) => {
      if (key.kind === "thread" && key.bindingId === BOUND.bindingId) await gate.promise;
      return load(ns, key);
    };
  });
  await data.start();
  await settle();

  const ref = createNavigationContainerRef<Record<string, object | undefined>>();
  await render(
    <AppDataContext.Provider value={data}>
      <Providers surface={false}>
        <NavigationContainer ref={ref}>
          <Stack.Navigator>
            <Stack.Screen
              name="Terminal"
              component={TerminalScreen as never}
              initialParams={{ machine: MAC, thread: "t1" }}
            />
            <Stack.Screen name="Thread">
              {({ route }) => <Text testID="thread">{JSON.stringify(route.params)}</Text>}
            </Stack.Screen>
          </Stack.Navigator>
        </NavigationContainer>
      </Providers>
    </AppDataContext.Provider>,
  );
  await act(settle);
  const view = screen.getByTestId("terminal.view");
  await act(async () => {
    fireEvent(view, "resize", { nativeEvent: { cols: 80, rows: 24, replies: "" } });
    await settle();
  });
  expect(terminalStore.thread(MAC, "t1")?.tabs[0]?.controller.state.terminalId).toBe("term-1");
  await act(async () => {
    fireEvent(view, "selection", { nativeEvent: { active: true } });
    await settle();
  });
  return { data, double, ref, release: () => gate.resolve() };
}

/** Attaches the selection; the thread then answers with its binding. */
async function attach(terminal: AttachHarness) {
  await fireEvent.press(screen.getByTestId("terminal.selection.attach"));
  await act(settle);
  const stream = terminal.double.latest("thread", "t1");
  await act(async () => {
    terminal.double.send(stream, "thread", [snapshot(threadSummary("t1", 10), [], 10)], 10);
    await settle();
  });
}

const text = (data: AppData, key: typeof BOUND | typeof UNBOUND) =>
  data.draft(MAC, key).state.peek()?.text ?? "";

describe("attaching terminal output to the thread's draft", () => {
  it("adds to the saved draft when the attach is made while it is still loading", async () => {
    const terminal = await terminalWithSavedDraft();
    await attach(terminal);
    // Waiting for the saved draft: nothing written, a second attach is held off.
    expect(screen.getByTestId("terminal.selection.attach").props.accessibilityState).toMatchObject({
      disabled: true,
      busy: true,
    });
    expect(terminal.ref.getCurrentRoute()?.name).toBe("Terminal");
    await act(async () => {
      terminal.release();
      await settle();
    });
    const draft = text(terminal.data, BOUND);
    expect(draft.startsWith("saved text ")).toBe(true);
    expect(draft).toContain("[Terminal output](");
    expect(draft).toContain(encodeURIComponent("12 passed"));
    expect(text(terminal.data, UNBOUND)).toBe("");
    expect(terminal.ref.getCurrentRoute()).toMatchObject({
      name: "Thread",
      params: { machine: MAC, thread: "t1", focus: "composer" },
    });
    expect(Alert.alert).not.toHaveBeenCalled();
    await terminal.data.stop();
  });

  it("shows the deadline error, stays on the terminal and writes nothing", async () => {
    const terminal = await terminalWithSavedDraft();
    await attach(terminal);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(INSERT_DEADLINE_MS - 1);
      await settle();
    });
    expect(Alert.alert).not.toHaveBeenCalled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
      await settle();
    });
    expect(Alert.alert).toHaveBeenCalledWith("Not attached", INSERT_UNREACHABLE);
    expect(terminal.ref.getCurrentRoute()?.name).toBe("Terminal");
    expect(screen.getByTestId("terminal.selection.attach").props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
    });
    // The read finishing afterwards leaves the saved draft as it was.
    await act(async () => {
      terminal.release();
      await settle();
    });
    expect(text(terminal.data, BOUND)).toBe("saved text");
    expect(text(terminal.data, UNBOUND)).toBe("");
    await terminal.data.stop();
  });

  it("shows an error and writes nothing when the thread is bound anew while its draft loads", async () => {
    const terminal = await terminalWithSavedDraft();
    await attach(terminal);
    // Another session takes the thread before the first binding's draft has loaded:
    // the conversation the terminal would open now shows binding-2's draft.
    const rebound = { ...threadSummary("t1", 11), binding_id: "binding-2" };
    await act(async () => {
      terminal.double.send(
        terminal.double.latest("thread", "t1"),
        "thread",
        [snapshot(rebound, [], 11)],
        11,
      );
      await settle();
    });
    await act(async () => {
      terminal.release();
      await settle();
    });
    expect(Alert.alert).toHaveBeenCalledWith("Not attached", INSERT_CHANGED);
    expect(terminal.ref.getCurrentRoute()?.name).toBe("Terminal");
    expect(text(terminal.data, BOUND)).toBe("saved text");
    expect(text(terminal.data, { ...BOUND, bindingId: "binding-2" })).toBe("");
    await terminal.data.stop();
  });
});
