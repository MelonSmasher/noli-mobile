/**
 * Test harness: the real AppData over SQLite (TestStorage) and the facade
 * double, with a machine that grants Tasks, rendered in a small navigator,
 * so Tasks tests cross the real data boundary. Test-only.
 */
import type {
  ForgeCacheContext,
  Project,
  ServerInfo,
  ShellItem,
  UiCommand,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";
import { createStaticNavigation, type ParamListBase } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen, type RenderResult } from "@testing-library/react-native";
import { isValidElement, type ComponentType } from "react";
import { Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import type { StatusSnapshot } from "../../../../modules/noli-runtime";
import { createFacadeClient } from "../../../../modules/noli-runtime/src/client";
import { SAFE_AREA_METRICS } from "../../../__render__/render-checks";
import { BrandClockProvider } from "../../../brand";
import { AppData } from "../../../data/app-data";
import { AppDataContext } from "../../../data/hooks";
import type { Clock } from "../../../data/observable";
import { FacadeDouble } from "../../../data/testing/facade-double";
import { ManualScheduler, settle, TestStorage } from "../../../storage/testing/harness";
import { ThemeProvider } from "../../../ui/theme";
import { facadeOrder } from "./facade-order";

export const MACHINE = "mac";
export const TASKS_FEATURES = ["tasks@1", "forge.reads@1", "forge.approvals@1", "forge.accounts@1"];

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

export type Answer =
  | { readonly result: UiCommandResult }
  | { readonly error: { readonly class: string; readonly code: string; readonly message: string } };

export interface RealData {
  readonly data: AppData;
  readonly double: FacadeDouble;
  /** Answers for journaled writes, in order. */
  readonly dispatches: Answer[];
  /** Answers for reads by command name (`forge.approvals` by `<name>:<op>`). */
  readonly reads: Map<string, (command: UiCommand) => Answer>;
  /** Commands sent, as `<name>` or `forge.approvals:<op>`, reads and writes in order. */
  sent(): string[];
  /** The JSON of every write dispatched. */
  written(): unknown[];
  stop(): Promise<void>;
}

const resolve = (answer: Answer): Promise<string> =>
  "result" in answer
    ? Promise.resolve(JSON.stringify(facadeOrder(answer.result)))
    : Promise.reject(
        Object.assign(new Error(JSON.stringify(answer.error)), { code: "client_error" }),
      );

function nameOf(command: UiCommand): string {
  return command.command === "forge.approvals"
    ? `forge.approvals:${command.request.op}`
    : command.command;
}

/** AppData with one machine; `state` "offline" makes it unreachable. */
export async function startData(
  options: { readonly features?: readonly string[]; readonly state?: "connected" | "offline" } = {},
): Promise<RealData> {
  const double = new FacadeDouble();
  const features = options.features ?? TASKS_FEATURES;
  const state = options.state ?? "connected";
  double.machinesJson = () =>
    JSON.stringify({
      revision: "1",
      machines: [
        {
          machine: { id: double.machineId, label: "Studio", transport: { kind: "mesh" } },
          state:
            state === "connected"
              ? {
                  state: "connected",
                  server: { server_id: double.serverId },
                  session: { method: "paired_key", session_id: "session-1" },
                  features,
                }
              : { state: "failed", code: "unreachable", reason: "unreachable" },
        },
      ],
    });
  const clock = new TestClock();
  const dispatches: Answer[] = [];
  const reads = new Map<string, (command: UiCommand) => Answer>();
  const order: string[] = [];
  const written: unknown[] = [];
  double.dispatchResult = () => {
    const call = [...double.calls].reverse().find((entry) => entry.kind === "dispatch");
    written.push(call?.payload);
    const next = dispatches.shift();
    if (!next) throw new Error("No scripted answer for this write.");
    return resolve(next);
  };
  const dispatch = double.native.dispatch;
  double.native.dispatch = async (operation, json) => {
    const parsed = JSON.parse(json) as { command: UiCommand };
    order.push(nameOf(parsed.command));
    return dispatch(operation, json);
  };
  double.native.call = async (_machine, json) => {
    const call = JSON.parse(json) as { command: UiCommand };
    double.calls.push({ kind: "call", payload: call });
    order.push(nameOf(call.command));
    const answer = reads.get(nameOf(call.command)) ?? reads.get(call.command.command);
    if (!answer) throw new Error(`No scripted answer for ${nameOf(call.command)}.`);
    return resolve(answer(call.command));
  };
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const storage = new TestStorage();
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => ({ storage: await storage.open(), discarded: null }),
    clock,
    randomBytes: (count) => new Uint8Array(count).fill(7),
    onError: () => undefined,
  });
  await data.start();
  await settle();
  return {
    data,
    double,
    dispatches,
    reads,
    sent: () => [...order],
    written: () => [...written],
    stop: () => data.stop(),
  };
}

/** Renders `screen` as the only route with `params`, over the real data. */
export async function renderScreen(
  data: AppData,
  screen: ComponentType<never>,
  params: ParamListBase[string],
  appearance: "light" | "dark" = "dark",
): Promise<RenderResult> {
  const Root = createNativeStackNavigator({
    screens: {
      Screen: { screen: screen as ComponentType, initialParams: params },
      Thread: () => <Text testID="probe.thread">thread</Text>,
      ForgeApproval: () => <Text testID="probe.approval">approval</Text>,
      Tasks: () => <Text testID="probe.tasks">tasks</Text>,
    },
  });
  const Navigation = createStaticNavigation(Root);
  const result = await render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance={appearance}>
        <BrandClockProvider reducedMotion>
          <AppDataContext.Provider value={data}>
            <Navigation />
          </AppDataContext.Provider>
        </BrandClockProvider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
  await settle();
  return result;
}

export { settle };

/** A scripted read answer: `result` as the server's answer to `command`. */
export function answer(command: string, result: unknown): Answer {
  return { result: { command, result } as UiCommandResult };
}

/**
 * Makes a project ready for the project routes: the machine names the
 * repository's forge account (`forge cache_context`) and, once the route
 * opens the inbox, publishes the project on it.
 */
export function serveProject(real: RealData, context: ForgeCacheContext): void {
  real.reads.set("forge", () => answer("forge", { op: "cache_context", result: context }));
}

export async function publishProject(real: RealData, project: Project): Promise<void> {
  await act(async () => {
    real.double.send(
      real.double.latest("shell"),
      "shell",
      [
        facadeOrder({
          type: "snapshot",
          reason: "initial",
          position: 1,
          projects: [project],
          threads: [],
        } as const),
      ],
      1,
    );
    await settle();
  });
}

/** Publishes the machine's server info (its forge accounts) on the `server` stream. */
export async function publishServerInfo(real: RealData, info: ServerInfo): Promise<void> {
  // FacadeDouble.send types the thread and shell streams only; the envelope
  // it builds carries any stream name, and ServerInfoSlot reads `server`.
  const stream = "server" as "shell";
  const item = facadeOrder(info) as unknown as ShellItem;
  await act(async () => {
    real.double.send(real.double.latest("server"), stream, [item]);
    await settle();
  });
}

/**
 * Lays out the route's list at the device's size, as native layout would,
 * so LegendList mounts the rows in its window (it mounts none before).
 */
export async function layOut(testID: string, height = 874): Promise<void> {
  await act(async () => {
    fireEvent(screen.getByTestId(testID), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 402, height } },
    });
    await settle();
  });
}

/** Pull to refresh on the route's list: its RefreshControl's `onRefresh`, as the gesture calls it. */
export async function pull(testID: string): Promise<void> {
  const control: unknown = screen.getByTestId(testID).props.refreshControl;
  if (!isValidElement<{ onRefresh?: () => void }>(control) || !control.props.onRefresh) {
    throw new Error(`${testID} has no pull to refresh.`);
  }
  const refresh = control.props.onRefresh;
  await act(async () => {
    refresh();
    await settle();
  });
}
