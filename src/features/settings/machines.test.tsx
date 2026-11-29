import type { ConnectionState } from "@melonsmasher/noli-contracts";
import { NavigationContext } from "@react-navigation/native";
import { act, fireEvent, screen, within } from "@testing-library/react-native";
import { Alert, type AlertButton, AppState, type AppStateStatus, Share } from "react-native";

import { TestStorage } from "../../storage/testing/harness";
import {
  preferenceEntry,
  preferences,
  SAMPLE_PREFERENCES,
  serverInfo,
} from "./__fixtures__/server";
import { type LogEntry, LOG_SNAPSHOT_KEY } from "./connection-log";
import { ConnectionLogScreen } from "./ConnectionLogScreen";
import { MachineScreen } from "./MachineScreen";
import { MachinesScreen } from "./MachinesScreen";
import {
  OVERFLOW_FIRST_MS,
  OVERFLOW_MAX_MS,
  PREFERENCES_SNAPSHOT_KEY,
} from "./usePreferenceSnapshot";
import {
  MAC,
  renderWith,
  type ScriptedMachine,
  type SettingsData,
  settle,
  settleIo,
  startSettingsData,
  wrapped,
} from "./__fixtures__/harness";

const mockNavigation = { navigate: jest.fn(), setOptions: jest.fn(), goBack: jest.fn() };
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual<object>("@react-navigation/native"),
  useNavigation: () => mockNavigation,
}));

const CONNECTED: ConnectionState = {
  state: "connected",
  server: { server_id: "srv-1" } as never,
  session: { method: "paired_key", session_id: "session-1" } as never,
  features: ["threads", "terminal"],
};
const machine = (id: string, label: string, state: ConnectionState): ScriptedMachine => ({
  id,
  label,
  state,
});
const route = (id: string) => ({ params: { machine: id } }) as never;
const row = (id: string) => screen.getByTestId(`machine.${id.slice(0, 12)}`);

/** Answers the next Alert with its destructive (or, failing that, last) button. */
function confirmAlerts() {
  return jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons?: AlertButton[]) => {
    (buttons?.find((b) => b.style === "destructive") ?? buttons?.at(-1))?.onPress?.();
  });
}

let h: SettingsData;
beforeEach(async () => {
  jest.clearAllMocks();
  h = await startSettingsData();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await h.stop();
});

describe("Settings → Machines: each status, labelled distinctly", () => {
  it("names connected, connecting with stage, reconnecting, sleeping, revoked, update required and setup needed", async () => {
    await h.setMachines([
      machine(MAC, "studio", CONNECTED),
      machine("b".repeat(64), "laptop", { state: "connecting", attempt: 1, stage: "handshake" }),
      machine("c".repeat(64), "nas", {
        state: "reconnecting",
        attempt: 2,
        code: "connection_lost",
        reason: "stream closed by peer",
        retry_in_ms: 4000,
      }),
      machine("d".repeat(64), "linux-box", {
        state: "reconnecting",
        attempt: 3,
        code: "server_unreachable",
        reason: "no route",
        retry_in_ms: 8000,
      }),
      machine("e".repeat(64), "old-phone-host", {
        state: "failed",
        code: "session_revoked",
        reason: "revoked",
      }),
      machine("f".repeat(64), "old-mac", {
        state: "failed",
        code: "server_update_required",
        reason: "The server speaks wire [0]; this app speaks 1–1.",
      }),
    ]);
    await renderWith(h, <MachinesScreen />);
    await h.sendItem("server", serverInfo({ agents: [] }));

    const label = (id: string) => within(row(id));
    expect(label(MAC).getByText("Setup needed")).toBeOnTheScreen();
    expect(label("b".repeat(64)).getByText("Connecting")).toBeOnTheScreen();
    expect(label("b".repeat(64)).getByText("Checking its identity.")).toBeOnTheScreen();
    expect(label("c".repeat(64)).getByText("Reconnecting")).toBeOnTheScreen();
    expect(label("c".repeat(64)).getByText(/stream closed by peer/)).toBeOnTheScreen();
    expect(label("d".repeat(64)).getByText("Sleeping")).toBeOnTheScreen();
    expect(
      label("d".repeat(64)).getByText(/only while its Noli app or noli-server is running/),
    ).toBeOnTheScreen();
    expect(label("e".repeat(64)).getByText("Revoked")).toBeOnTheScreen();
    expect(label("f".repeat(64)).getByText("Update required")).toBeOnTheScreen();
    expect(screen.getByTestId("machines.paired")).toHaveTextContent(
      /reachable only while its Noli app or noli-server is running and the machine is awake/,
    );
  });

  it("calls a pinned machine answering with another key Key changed", async () => {
    await h.setMachines([
      machine(MAC, "studio", { state: "connecting", attempt: 2, stage: "mesh" }),
    ]);
    // Another key answers under studio's tailnet node.
    h.fake.setStatus({
      ...h.fake.port.latestStatus()!.status,
      peers: [
        { peer_id: "n0", instance_id: "9".repeat(64), name: "studio", online: true, paired: false },
      ],
    });
    await renderWith(h, <MachinesScreen />);
    expect(within(row(MAC)).getByText("Key changed")).toBeOnTheScreen();
  });

  it("keeps two machines with one name apart by their IDs", async () => {
    await h.setMachines([
      machine("1".repeat(64), "studio", CONNECTED),
      machine("2".repeat(64), "studio", { state: "failed", code: "session_revoked", reason: "x" }),
    ]);
    await renderWith(h, <MachinesScreen />);
    expect(within(row("1".repeat(64))).getByText(/ID 111111111111…/)).toBeOnTheScreen();
    expect(within(row("2".repeat(64))).getByText("Revoked")).toBeOnTheScreen();
    await fireEvent.press(row("2".repeat(64)));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Settings", {
      screen: "Machine",
      params: { machine: "2".repeat(64) },
    });
  });

  it("dates a machine that went away while Noli ran, and reconnects it without pairing", async () => {
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    h.clock.now = Date.parse("2026-10-19T12:05:00Z");
    // The desktop app quits: its server stops answering.
    await h.setMachines([
      machine(MAC, "studio", {
        state: "reconnecting",
        attempt: 1,
        code: "server_unreachable",
        reason: "connection refused",
        retry_in_ms: 2000,
      }),
    ]);
    expect(screen.getByTestId("machine.status.label")).toHaveTextContent("Sleeping");
    expect(screen.getByTestId("machine.seen")).toHaveTextContent(
      /Not connected since (\d\d:\d\d|[A-Z][a-z]{2} \d{1,2})/,
    );
    expect(screen.getByTestId("machine.status")).toHaveTextContent(
      /reachable only while its Noli app/,
    );
    // Relaunched: the same pin connects again; nothing was paired.
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    expect(screen.getByTestId("machine.status.label")).toHaveTextContent("Connected");
    expect(screen.queryByTestId("machine.seen")).toBeNull();
    expect(h.fake.calls.filter((call) => call.startsWith("pair"))).toEqual([]);
  });
});

describe("Settings → Machines → a machine", () => {
  it("reconnects through the client's supervisor, only while not connected", async () => {
    await h.setMachines([
      machine(MAC, "studio", { state: "failed", code: "handshake", reason: "TLS alert" }),
    ]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    await fireEvent.press(screen.getByTestId("machine.reconnect"));
    await act(settle);
    expect(h.reconnects).toEqual([MAC]);
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    expect(screen.getByTestId("machine.reconnect")).toBeDisabled();
  });

  it("forgets the machine without touching its threads, and asks for pairing to add it back", async () => {
    const alert = confirmAlerts();
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await h.data.snapshots.put(MAC, "settings.preferences", SAMPLE_PREFERENCES);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    h.fake.onNext("forget", { ...h.fake.port.latestStatus()!.status, servers: [] });
    await fireEvent.press(screen.getByTestId("machine.forget"));
    expect(alert.mock.calls[0]?.[1]).toMatch(/Threads on studio aren't touched/);
    expect(await screen.findByTestId("machines.forgotten.title")).toHaveTextContent(
      "Forgot studio",
    );
    expect(h.fake.calls).toContain(`forget ${MAC}`);
    // Nothing that targets it stays on the phone…
    expect(await h.data.snapshots.get(MAC, "settings.preferences")).toBeNull();
    // …and nothing was sent to it: no thread was deleted or archived.
    expect(h.double.calls.filter((call) => call.kind !== "call")).toEqual([]);
    // Coming back needs pairing: the machine is no longer paired.
    await h.setMachines([]);
    await fireEvent.press(screen.getByTestId("machines.forgotten.done"));
    expect(screen.getByTestId("machine.missing")).toHaveTextContent(/Pair it from Machines/);
  });

  it("doesn't forget when the user cancels", async () => {
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    await fireEvent.press(screen.getByTestId("machine.forget"));
    expect(h.fake.calls.filter((call) => call.startsWith("forget"))).toEqual([]);
  });

  it("shows what runs there, read only, from the server stream", async () => {
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    await h.sendItem("server", serverInfo());
    expect(screen.getByTestId("machine.versions")).toHaveTextContent(/0\.1\.0/);
    expect(screen.getByTestId("machine.versions")).toHaveTextContent(
      /wire 1 · UI API 1 · agent protocol 1 · context references 1/,
    );
    expect(screen.getByTestId("machine.agents")).toHaveTextContent(/14\.2\.0, up to date/);
    expect(screen.getByTestId("machine.agents")).toHaveTextContent(/0\.4\.1, 0\.4\.2 available/);
    expect(screen.getByTestId("machine.features")).toHaveTextContent("terminal, threads");
    // Nothing on the page can change the machine: no update, install or settings controls.
    expect(within(screen.getByTestId("machine.agents")).queryAllByRole("button")).toEqual([]);
  });

  it("shows effective preferences read only, with source, conflict and Change on desktop", async () => {
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    expect(h.double.opens.map((open) => open.request)).toContainEqual({ stream: "preferences" });
    await h.sendItem("preferences", SAMPLE_PREFERENCES);
    const section = screen.getByTestId("machine.preferences");
    expect(screen.getByTestId("machine.pref.default_workspace")).toHaveTextContent(
      "A new worktree",
    );
    expect(within(section).getByText("Set for this machine · Change on desktop")).toBeOnTheScreen();
    expect(
      within(section).getByText(/Machines disagree \(On from studio, Off from laptop\)/),
    ).toBeOnTheScreen();
    expect(screen.getByTestId("machine.pref.task_dismissal")).toHaveTextContent("5 minutes");
    // Only what shapes this phone: the status refresh interval isn't shown.
    expect(within(section).queryByText(/refresh/i)).toBeNull();
    expect(within(section).queryAllByRole("button")).toEqual([]);
    expect(within(section).queryAllByRole("switch")).toEqual([]);
    expect(h.double.calls.filter((call) => call.kind !== "call")).toEqual([]);
  });

  it("saves the preferences it read, and shows them dated while the machine is away", async () => {
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    const first = await renderWith(h, <MachineScreen route={route(MAC)} />);
    await h.sendItem("preferences", SAMPLE_PREFERENCES);
    expect((await h.data.snapshots.get(MAC, "settings.preferences"))?.value).toEqual(
      SAMPLE_PREFERENCES,
    );
    first.unmount();
  });

  it("shows saved preferences while the machine is away", async () => {
    // Connected once, so the phone holds this server's cache.
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await h.data.snapshots.put(MAC, "settings.preferences", SAMPLE_PREFERENCES);
    await h.setMachines([
      machine(MAC, "studio", {
        state: "reconnecting",
        attempt: 1,
        code: "server_unreachable",
        reason: "no route",
        retry_in_ms: 2000,
      }),
    ]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    expect(await screen.findByTestId("machine.pref.default_workspace")).toHaveTextContent(
      "A new worktree",
    );
    expect(screen.getByTestId("machine.preferences")).toHaveTextContent(/As last read/);
  });
});

describe("Settings → Machines → a machine: preferences over time", () => {
  const UNREACHABLE: ConnectionState = {
    state: "reconnecting",
    attempt: 1,
    code: "server_unreachable",
    reason: "connection refused",
    retry_in_ms: 2000,
  };
  const CHECKOUT = preferences([
    preferenceEntry({
      key: { field: "default_workspace" },
      effective: { field: "default_workspace", value: "checkout" },
      source: "this_machine",
    }),
  ]);
  const preferenceStreams = () =>
    h.double.opens
      .filter(
        ({ request }) =>
          typeof request === "object" &&
          request !== null &&
          "stream" in request &&
          request.stream === "preferences",
      )
      .map((open) => open.streamId);
  const footer = () => screen.getByTestId("machine.preferences");

  it("marks live preferences as last read when the machine drops, without leaving the page", async () => {
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    await h.sendItem("preferences", SAMPLE_PREFERENCES);
    expect(footer()).not.toHaveTextContent(/As last read/);
    await h.setMachines([machine(MAC, "studio", UNREACHABLE)]);
    expect(screen.getByTestId("machine.pref.default_workspace")).toHaveTextContent(
      "A new worktree",
    );
    expect(footer()).toHaveTextContent(/As last read/);
  });

  it("never shows one machine's preferences under another's name when the route changes", async () => {
    const LAPTOP = "b".repeat(64);
    await h.setMachines([machine(MAC, "studio", CONNECTED), machine(LAPTOP, "laptop", CONNECTED)]);
    await h.data.snapshots.put(MAC, PREFERENCES_SNAPSHOT_KEY, SAMPLE_PREFERENCES);
    await h.data.snapshots.put(LAPTOP, PREFERENCES_SNAPSHOT_KEY, CHECKOUT);
    await h.setMachines([
      machine(MAC, "studio", UNREACHABLE),
      machine(LAPTOP, "laptop", UNREACHABLE),
    ]);
    const view = await renderWith(h, <MachineScreen route={route(MAC)} />);
    expect(screen.getByTestId("machine.pref.default_workspace")).toHaveTextContent(
      "A new worktree",
    );
    await view.rerender(wrapped(h, <MachineScreen route={route(LAPTOP)} />));
    // At once: studio's values are gone before laptop's are read.
    expect(screen.queryByText("A new worktree")).toBeNull();
    await settleIo();
    expect(screen.getByTestId("machine.pref.default_workspace")).toHaveTextContent(
      "The current checkout",
    );
    expect(screen.queryByText("A new worktree")).toBeNull();
  });

  /** MachineScreen in a navigator whose focus the test sets (a pushed page blurs it). */
  function focusablePage() {
    let focused = true;
    const listeners = new Set<() => void>();
    const navigation = {
      isFocused: () => focused,
      addListener: (_type: "focus" | "blur", listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    return {
      render: () =>
        renderWith(
          h,
          <NavigationContext.Provider value={navigation as never}>
            <MachineScreen route={route(MAC)} />
          </NavigationContext.Provider>,
        ),
      async focus(next: boolean) {
        focused = next;
        await act(async () => {
          for (const listener of [...listeners]) listener();
        });
        await settleIo();
      },
    };
  }

  /** Holds the timers of OVERFLOW_FIRST_MS or more (the backoff's) for the test to run. */
  function holdBackoffTimers() {
    const realSetTimeout = globalThis.setTimeout;
    const held: { readonly ms: number; readonly run: () => void }[] = [];
    jest.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: () => void,
      ms?: number,
    ) => {
      if ((ms ?? 0) < OVERFLOW_FIRST_MS) return realSetTimeout(callback, ms);
      held.push({ ms: ms!, run: callback });
      return 0;
    }) as typeof setTimeout);
    return {
      /** The one backoff timer pending now. */
      take() {
        expect(held).toHaveLength(1);
        return held.pop()!;
      },
      get pending() {
        return held.length;
      },
    };
  }
  const OVERFLOW = { reason: "overflow", position: "4" as never } as const;

  it("backs off repeated overflow reopens, and starts over once a snapshot arrives", async () => {
    const timers = holdBackoffTimers();
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    await h.sendItem("preferences", SAMPLE_PREFERENCES);
    const waits: number[] = [];
    for (let overflow = 0; overflow < 7; overflow += 1) {
      const opens = preferenceStreams().length;
      await h.endStream("preferences", OVERFLOW);
      await settleIo();
      expect(footer()).toHaveTextContent(/As last read/);
      // Nothing reopens before the wait is over: at most one open per wait.
      expect(preferenceStreams()).toHaveLength(opens);
      const timer = timers.take();
      waits.push(timer.ms);
      await act(async () => timer.run());
      await settleIo();
      expect(preferenceStreams()).toHaveLength(opens + 1);
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30_000, OVERFLOW_MAX_MS]);
    // A usable snapshot resets the wait.
    await h.sendItem("preferences", SAMPLE_PREFERENCES);
    expect(footer()).not.toHaveTextContent(/As last read/);
    await h.endStream("preferences", OVERFLOW);
    await settleIo();
    expect(timers.take().ms).toBe(OVERFLOW_FIRST_MS);
  });

  it("stops recovering from an overflow once the page is hidden", async () => {
    const timers = holdBackoffTimers();
    const page = focusablePage();
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await page.render();
    await h.sendItem("preferences", SAMPLE_PREFERENCES);
    await h.endStream("preferences", OVERFLOW);
    await settleIo();
    const timer = timers.take();
    await page.focus(false);
    await act(async () => timer.run());
    await settleIo();
    expect(preferenceStreams()).toHaveLength(1);
    expect(timers.pending).toBe(0);
    // Shown again, it reads at once.
    await page.focus(true);
    expect(preferenceStreams()).toHaveLength(2);
  });

  it("shows why a stream failed, and tries again after the data layer's wait", async () => {
    await h.stop();
    h = await startSettingsData(undefined, { retryMs: 400 });
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    await h.sendItem("preferences", SAMPLE_PREFERENCES);
    await h.endStream("preferences", {
      reason: "failed",
      error: {
        class: "internal",
        code: "preferences.failed",
        correlation_id: "c1",
        message: "The preference store is locked.",
        retry: "later",
      } as never,
    });
    expect(footer()).toHaveTextContent(/Not updating: The preference store is locked\./);
    expect(footer()).toHaveTextContent(/As last read/);
    expect(preferenceStreams()).toHaveLength(1);
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 500);
      await promise;
    });
    await settleIo();
    expect(preferenceStreams()).toHaveLength(2);
  });

  it("doesn't reopen a stream the machine completed", async () => {
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    await h.sendItem("preferences", SAMPLE_PREFERENCES);
    await h.endStream("preferences", { reason: "completed" });
    await settleIo();
    expect(footer()).toHaveTextContent(/As last read/);
    expect(preferenceStreams()).toHaveLength(1);
  });

  it("closes the stream while the page is hidden or the app is in the background", async () => {
    const appListeners = new Set<(state: AppStateStatus) => void>();
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
      appListeners.add(listener as (state: AppStateStatus) => void);
      return { remove: () => appListeners.delete(listener as (state: AppStateStatus) => void) };
    });
    const appState = async (state: AppStateStatus) => {
      await act(async () => {
        for (const listener of [...appListeners]) listener(state);
      });
      await settleIo();
    };
    const page = focusablePage();
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await page.render();
    const [first] = preferenceStreams();
    expect(h.double.closes).not.toContain(first);
    // Connection log pushed over it: the page stays mounted, hidden.
    await page.focus(false);
    expect(h.double.closes).toContain(first);
    expect(preferenceStreams()).toHaveLength(1);
    await page.focus(true);
    expect(preferenceStreams()).toHaveLength(2);
    const second = preferenceStreams()[1]!;
    await appState("background");
    expect(h.double.closes).toContain(second);
    expect(preferenceStreams()).toHaveLength(2);
    await appState("active");
    expect(preferenceStreams()).toHaveLength(3);
  });
});

describe("Settings → Machines: reset", () => {
  it("resets after confirmation, and a locked keychain changes nothing", async () => {
    confirmAlerts();
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await h.data.snapshots.put(MAC, "settings.preferences", SAMPLE_PREFERENCES);
    h.fake.failNext("reset", "key_locked", "keystore locked");
    const view = await renderWith(h, <MachinesScreen />);
    await fireEvent.press(view.getByTestId("mesh.reset"));
    expect(await view.findByTestId("mesh.resetOutcome.title")).toHaveTextContent(
      "Nothing was reset",
    );
    expect((await h.data.snapshots.get(MAC, "settings.preferences"))?.value).toEqual(
      SAMPLE_PREFERENCES,
    );
    await fireEvent.press(view.getByTestId("mesh.resetOutcome.done"));
    h.fake.onNext("reset", { instance_id: "9".repeat(64), enabled: true, state: "online" });
    await fireEvent.press(view.getByTestId("mesh.reset"));
    expect(await view.findByTestId("mesh.resetOutcome.title")).toHaveTextContent(
      "Noli Mesh was reset",
    );
    expect(view.getByTestId("machines.empty")).toBeOnTheScreen();
    expect(await h.data.snapshots.get(MAC, "settings.preferences")).toBeNull();
  });
});

describe("connection log", () => {
  const savedLog = async () =>
    ((await h.data.snapshots.get<LogEntry[]>(MAC, LOG_SNAPSHOT_KEY))?.value ?? []).map(
      (entry) => entry.detail,
    );

  it("records the stages this phone saw, survives a restart and exports redacted text", async () => {
    const storage = new TestStorage();
    await h.stop();
    h = await startSettingsData(storage);
    const before = await renderWith(h, <ConnectionLogScreen route={route(MAC)} />);
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    const LEAKS =
      /abcdefghijklmnop|100\.64|fd7a|tail1234|ts\.net|studio\.fr|nas\.ca|box\.network|relay\.codes/;
    h.clock.now += 60_000;
    await h.setMachines([
      machine(MAC, "studio", {
        state: "reconnecting",
        attempt: 1,
        code: "mesh.unavailable",
        reason:
          "closed; token Bearer abcdefghijklmnopqrstuvwxyz by 100.64.0.12:443 ([fd7a:115c:a1e0::12]:41641, studio.tail1234.ts.net); " +
          "dial tcp studio.fr:443; lookup nas.ca; connect to box.network; https://relay.codes",
        retry_in_ms: 1000,
      }),
    ]);
    await act(() => h.log.idle());
    // What is stored has no secret and no address; the error code stays.
    const stored = (await savedLog()).join("\n");
    expect(stored).toMatch(/closed; token \[redacted token\] by \[redacted address\]/);
    expect(stored).toMatch(/\[mesh\.unavailable\]/);
    expect(stored).not.toMatch(LEAKS);
    await before.unmount();
    await h.stop();

    h = await startSettingsData(storage);
    const view = await renderWith(h, <ConnectionLogScreen route={route(MAC)} />);
    await h.setMachines([
      machine(MAC, "studio", { state: "connecting", attempt: 1, stage: "mesh" }),
    ]);
    await act(() => h.log.idle());
    // Relaunched, the machine is offline until Noli Mesh lists it again.
    expect(h.log.entries(MAC).map((entry) => entry.state)).toEqual([
      "connected",
      "reconnecting",
      "offline",
      "connecting",
    ]);
    const entries = view.getByTestId("connectionLog.entries");
    expect(entries).toHaveTextContent(/Connecting: reaching it over Noli Mesh/);
    expect(entries).toHaveTextContent(/closed; token \[redacted token\]/);
    expect(entries).toHaveTextContent(/Connected\./);
    const share = jest
      .spyOn(Share, "share")
      .mockResolvedValue({ action: Share.sharedAction, activityType: undefined });
    await fireEvent.press(view.getByTestId("connectionLog.export"));
    const content = share.mock.calls[0]?.[0];
    const message = content && "message" in content ? content.message : "";
    expect(message).toMatch(/^Noli connection log for studio \(mac\)/);
    expect(message).toMatch(/\[redacted address\] \(\[redacted address\], \[redacted host\]\)/);
    expect(message).toMatch(
      /dial tcp \[redacted host\]; lookup \[redacted host\]; connect to \[redacted host\]; https:\/\/\[redacted host\] \[mesh\.unavailable\]/,
    );
    expect(message).not.toMatch(LEAKS);
  });

  it("drops the log Clear cache deleted, and never saves it back with the next change", async () => {
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    const view = await renderWith(h, <ConnectionLogScreen route={route(MAC)} />);
    h.clock.now += 60_000;
    await h.setMachines([
      machine(MAC, "studio", { state: "failed", code: "handshake", reason: "before the clear" }),
    ]);
    h.clock.now += 60_000;
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await act(() => h.log.idle());
    expect(await savedLog()).toContain("before the clear [handshake].");

    h.clock.now += 60_000;
    const clearedAt = h.clock.now;
    await act(async () => {
      await h.data.clearCache({ drafts: "keep" });
    });
    await settleIo();
    expect(view.queryByText(/before the clear/)).toBeNull();
    // Only what this phone saw since: the connection as it is now.
    expect(h.log.entries(MAC).every((entry) => entry.atMs >= clearedAt)).toBe(true);

    // The next change is added to the new log; nothing from before the clear comes back.
    h.clock.now += 60_000;
    await h.setMachines([
      machine(MAC, "studio", { state: "failed", code: "handshake", reason: "after the clear" }),
    ]);
    await act(() => h.log.idle());
    const details = h.log.entries(MAC).map((entry) => entry.detail);
    expect(details.at(-1)).toBe("after the clear [handshake].");
    expect(details).not.toContain("before the clear [handshake].");
    expect(await savedLog()).toEqual(details);
    expect(view.queryByText(/before the clear/)).toBeNull();
  });

  it("dates a drop after a relaunch whose saved log already ended connected", async () => {
    const storage = new TestStorage();
    await h.stop();
    h = await startSettingsData(storage);
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    const before = await renderWith(h, <MachineScreen route={route(MAC)} />);
    await act(() => h.log.idle());
    await before.unmount();
    await h.stop();

    // Relaunched: connected again, as the saved log ended, then the desktop app quits.
    h = await startSettingsData(storage);
    h.clock.now = Date.parse("2026-10-19T13:00:00Z");
    await h.setMachines([machine(MAC, "studio", CONNECTED)]);
    await renderWith(h, <MachineScreen route={route(MAC)} />);
    await act(() => h.log.idle());
    h.clock.now = Date.parse("2026-10-19T13:05:00Z");
    await h.setMachines([
      machine(MAC, "studio", {
        state: "reconnecting",
        attempt: 1,
        code: "server_unreachable",
        reason: "connection refused",
        retry_in_ms: 2000,
      }),
    ]);
    await act(() => h.log.idle());
    expect(screen.getByTestId("machine.seen")).toHaveTextContent(
      /Not connected since (\d\d:\d\d|[A-Z][a-z]{2} \d{1,2})/,
    );
  });
});
