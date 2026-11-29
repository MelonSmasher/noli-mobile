/**
 * Test harness: the real AppData over SQLite (TestStorage) and the facade
 * double, rendered in the app's thread stack (Thread, Agents, ChildThread,
 * SessionSheet), so Agents tests cross the real data boundary: the thread
 * stream, `agents.list`/`agents.output` reads, journaled controls, saved
 * snapshots and drafts. Test-only.
 */
import type {
  AgentsListResult,
  BackgroundJob,
  LiveState,
  SubagentInfo,
  ThreadItem,
  ThreadSummary,
  UiCommand,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";
import {
  createNavigationContainerRef,
  NavigationContainer,
  type NavigationContainerRefWithCurrent,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { SafeAreaProvider, type Metrics } from "react-native-safe-area-context";
import { act, render } from "@testing-library/react-native";
import type { ReactElement } from "react";

import type { StatusSnapshot } from "../../../../modules/noli-runtime";
import { createFacadeClient } from "../../../../modules/noli-runtime/src/client";
import { SAFE_AREA_METRICS } from "../../../__render__/render-checks";
import { AppData } from "../../../data/app-data";
import { AppDataContext } from "../../../data/hooks";
import type { Clock } from "../../../data/observable";
import { FacadeDouble } from "../../../data/testing/facade-double";
import { GLASS_HEADER } from "../../../navigation/options";
import { IDLE_LIVE, threadSummary } from "../../../storage/testing/fixtures";
import { ManualScheduler, settle, TestStorage } from "../../../storage/testing/harness";
import { ChildThreadScreen } from "../ChildThreadScreen";
import { AgentsSheetScreen } from "../AgentsSheet";
import { SessionSheetScreen } from "../../metrics/SessionSheet";
import { Providers } from "../../composer/testing/render";
import { ConversationScreen } from "../../conversation/ConversationScreen";

export const MACHINE = "mac";
export const THREAD = "t1";

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

const storages: TestStorage[] = [];
/** Removes every database the harness made; call from `afterAll`. */
export function disposeStorages(): void {
  for (const test of storages.splice(0)) test.dispose();
}

export type Answer =
  | { readonly result: UiCommandResult }
  | { readonly error: { readonly class: string; readonly code: string; readonly message: string } };

const resolve = (answer: Answer): Promise<string> =>
  "result" in answer
    ? Promise.resolve(JSON.stringify(answer.result))
    : Promise.reject(
        Object.assign(new Error(JSON.stringify(answer.error)), { code: "client_error" }),
      );

/** Live state the bridge reports: children, controls and background jobs. */
export function liveWith(
  options: {
    readonly agents?: readonly SubagentInfo[];
    readonly controls?: AgentsListResult | null;
    readonly jobs?: readonly BackgroundJob[];
    readonly process?: LiveState["process"];
  } = {},
): LiveState {
  return {
    ...IDLE_LIVE,
    process: options.process ?? "live",
    subagents: [...(options.agents ?? options.controls?.agents ?? [])],
    ...(options.controls ? { agent_controls: options.controls } : {}),
    ...(options.jobs
      ? {
          work: {
            admitted_submission: false,
            hidden_queued: 0,
            jobs: [...options.jobs],
            pending_async_work: options.jobs.length > 0,
            queued: 0,
            settled: false,
            streaming: false,
            undelivered_results: 0,
          },
        }
      : {}),
  };
}

/** A snapshot of thread t1 as the server sends it. */
export function snapshotItem(
  live: LiveState,
  thread: Partial<ThreadSummary> = {},
  position = 10,
): ThreadItem {
  return {
    type: "snapshot",
    reason: "initial",
    snapshot: {
      thread: threadSummary(THREAD, position, thread),
      items: [],
      before: null,
      live,
      position,
    },
  };
}

/** A live event on the thread stream. */
export const liveItem = (event: unknown) => ({ type: "live", event }) as unknown as ThreadItem;

export interface RealData {
  readonly data: AppData;
  readonly double: FacadeDouble;
  /** Answers for journaled writes, in order; empty answers with the command's name. */
  readonly dispatches: Answer[];
  /** Answers for unjournaled reads by command name. */
  readonly reads: Map<string, (command: UiCommand) => Answer>;
  /** Reads sent (`agents.list`, `agents.output`, …), in order. */
  readNames(): string[];
  /** Journaled writes dispatched, in order. */
  written(): UiCommand[];
  /** Delivers a snapshot of thread t1 on its current stream. */
  snapshot(live: LiveState, thread?: Partial<ThreadSummary>, position?: number): Promise<void>;
  /** Delivers one live event on the thread stream. */
  event(event: unknown): Promise<void>;
  /** Delivers `items` on the thread stream in one batch. */
  batch(items: readonly ThreadItem[]): Promise<void>;
  /** The machine drops its connection. */
  disconnect(): Promise<void>;
  /** The machine reconnects (same server); the data layer's retry and stream reopen run. */
  reconnect(): Promise<void>;
  stop(): Promise<void>;
}

/** AppData with one paired, connected machine, on a fresh (or given) database. */
export async function startData(test: TestStorage = new TestStorage()): Promise<RealData> {
  if (!storages.includes(test)) storages.push(test);
  const double = new FacadeDouble();
  const clock = new TestClock();
  const dispatches: Answer[] = [];
  const reads = new Map<string, (command: UiCommand) => Answer>();
  const readNames: string[] = [];
  const written: UiCommand[] = [];
  let state: "connected" | "reconnecting" = "connected";
  let revision = 1;
  double.machinesJson = () =>
    JSON.stringify({
      revision: String(revision),
      machines: [
        {
          machine: { id: double.machineId, label: "Studio", transport: { kind: "mesh" } },
          state:
            state === "connected"
              ? {
                  state: "connected",
                  server: { server_id: double.serverId },
                  session: { method: "paired_key", session_id: "session-1" },
                  features: [],
                }
              : {
                  state: "reconnecting",
                  code: "timeout",
                  reason: "Timed out",
                  retry_in_ms: "1000",
                },
        },
      ],
    });
  double.dispatchResult = () => {
    const call = [...double.calls].reverse().find((entry) => entry.kind === "dispatch");
    const command = (call?.payload as [unknown, { command: UiCommand }] | undefined)?.[1].command;
    if (command) written.push(command);
    const next = dispatches.shift();
    if (!next) return Promise.resolve(JSON.stringify({ command: command?.command }));
    return resolve(next);
  };
  double.native.call = async (_machine, json) => {
    const call = JSON.parse(json) as { command: UiCommand };
    double.calls.push({ kind: "call", payload: call });
    readNames.push(call.command.command);
    const answer = reads.get(call.command.command);
    if (answer) return resolve(answer(call.command));
    if (call.command.command === "threads.history")
      return JSON.stringify({ command: "threads.history", result: { items: [], before: null } });
    throw Object.assign(
      new Error(
        JSON.stringify({ class: "state", code: "unscripted", message: call.command.command }),
      ),
      { code: "client_error" },
    );
  };
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => ({ storage: await test.open(), discarded: null }),
    clock,
    randomBytes: (count) => new Uint8Array(count).fill(7),
    onError: () => undefined,
  });
  await data.start();
  await settle();
  const bump = async () => {
    revision++;
    double.changeServer(double.serverId);
    await act(settle);
  };
  return {
    data,
    double,
    dispatches,
    reads,
    readNames: () => [...readNames],
    written: () => [...written],
    snapshot: async (live, thread = {}, position = 10) => {
      await act(async () => {
        double.send(
          double.latest("thread", THREAD),
          "thread",
          [snapshotItem(live, thread, position)],
          position,
        );
        await settle();
      });
    },
    event: async (event) => {
      await act(async () => {
        double.send(double.latest("thread", THREAD), "thread", [liveItem(event)]);
        await settle();
      });
    },
    batch: async (items) => {
      await act(async () => {
        double.send(double.latest("thread", THREAD), "thread", items);
        await settle();
      });
    },
    disconnect: async () => {
      state = "reconnecting";
      await bump();
    },
    reconnect: async () => {
      state = "connected";
      await bump();
      await act(() => clock.advance(60_000));
    },
    stop: () => data.stop(),
  };
}

type Routes = Record<string, object | undefined>;
const Stack = createNativeStackNavigator<Routes>();

/** Thread t1's stack over the real data: the conversation, the roster sheet, child threads, the Session sheet. */
export async function renderThreadStack(
  data: AppData,
  initial: { readonly route: string; readonly params?: object } = { route: "Thread" },
  appearance: "light" | "dark" = "dark",
  /** The window and its safe-area insets (status bar, notch, cutout); the app's test phone by default. */
  metrics: Metrics = SAFE_AREA_METRICS,
): Promise<NavigationContainerRefWithCurrent<Routes>> {
  const ref = createNavigationContainerRef<Routes>();
  const ui: ReactElement = (
    <AppDataContext.Provider value={data}>
      <Providers appearance={appearance}>
        <SafeAreaProvider initialMetrics={metrics}>
          <NavigationContainer ref={ref}>
            <Stack.Navigator initialRouteName={initial.route}>
              <Stack.Screen name="Thread" initialParams={{ machine: MACHINE, thread: THREAD }}>
                {() => <ConversationScreen machineId={MACHINE} threadId={THREAD} />}
              </Stack.Screen>
              <Stack.Screen
                name="Agents"
                component={AgentsSheetScreen as never}
                options={{ presentation: "formSheet" }}
                initialParams={initial.route === "Agents" ? initial.params : undefined}
              />
              <Stack.Screen
                name="ChildThread"
                component={ChildThreadScreen as never}
                options={GLASS_HEADER}
                initialParams={initial.route === "ChildThread" ? initial.params : undefined}
              />
              <Stack.Screen
                name="SessionSheet"
                component={SessionSheetScreen as never}
                options={{ presentation: "formSheet" }}
                initialParams={initial.route === "SessionSheet" ? initial.params : undefined}
              />
            </Stack.Navigator>
          </NavigationContainer>
        </SafeAreaProvider>
      </Providers>
    </AppDataContext.Provider>
  );
  await render(ui);
  await act(settle);
  return ref;
}

export { settle };
