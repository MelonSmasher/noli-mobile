/**
 * Test harness: the real AppData over SQLite (TestStorage) and the facade
 * double, rendered in a small navigator shaped like the app's (a NewThread
 * sheet stack and a Thread route), so new-thread tests cross the real data
 * boundary instead of mocking it. Test-only.
 */
import type { UiCommand, UiCommandResult } from "@melonsmasher/noli-contracts";
import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { createStaticNavigation, type ParamListBase } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { render, type RenderResult } from "@testing-library/react-native";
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

import { NewThreadDraftScreen } from "../NewThreadDraftScreen";
import { NewThreadProjectScreen } from "../NewThreadProjectScreen";
export const MACHINE = "mac";

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

/** What a scripted dispatch or read answers: a result, or a UiError to refuse with. */
export type Answer =
  | { readonly result: UiCommandResult }
  | { readonly error: { readonly class: string; readonly code: string; readonly message: string } }
  /** The connection drops before the answer: the outcome is unknown. */
  | { readonly lost: true };

export interface RealData {
  readonly data: AppData;
  readonly double: FacadeDouble;
  readonly clock: TestClock;
  readonly storage: TestStorage;
  /** Answers for dispatched mutations, in order; an empty queue is a test bug. */
  readonly dispatches: Answer[];
  /** Answers for reads (`data.call`) by command name. */
  readonly reads: Map<string, (command: UiCommand) => Answer>;
  /** Commands admitted to the journal, in order. */
  admitted(): string[];
  stop(): Promise<void>;
}

function reject(answer: Exclude<Answer, { result: UiCommandResult }>): Promise<never> {
  if ("lost" in answer) {
    return Promise.reject(
      Object.assign(new Error("The connection dropped."), { code: "cancelled" }),
    );
  }
  return Promise.reject(
    Object.assign(new Error(JSON.stringify(answer.error)), { code: "client_error" }),
  );
}

const resolve = (answer: Answer): Promise<string> =>
  "result" in answer ? Promise.resolve(JSON.stringify(answer.result)) : reject(answer);

/** Starts AppData on `storage` (a fresh one by default; pass one back for a restart). */
export async function startData(storage = new TestStorage()): Promise<RealData> {
  const double = new FacadeDouble();
  const clock = new TestClock();
  const dispatches: Answer[] = [];
  const reads = new Map<string, (command: UiCommand) => Answer>();
  double.dispatchResult = () => {
    const next = dispatches.shift();
    if (!next) throw new Error("No scripted answer for this dispatch.");
    return resolve(next);
  };
  double.native.call = async (_machine, json) => {
    const call = JSON.parse(json) as { command: UiCommand };
    double.calls.push({ kind: "call", payload: call });
    const answer = reads.get(call.command.command);
    if (!answer) throw new Error(`No scripted answer for ${call.command.command}.`);
    return resolve(answer(call.command));
  };
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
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
    clock,
    storage,
    dispatches,
    reads,
    admitted: () =>
      double.calls
        .filter((call) => call.kind === "admit")
        .map((call) => (call.payload as { command: { command: string } }).command.command),
    stop: () => data.stop(),
  };
}

/** Where the flow navigated: the Thread route's params. */
function ThreadProbe({ route }: { route: { params: { machine: string; thread: string } } }) {
  return <Text testID="probe.thread">{`${route.params.machine}/${route.params.thread}`}</Text>;
}

/**
 * Renders the `name` step inside a NewThread sheet stack over a root stack
 * that also has the Thread route, with `params`, in Evergruv `appearance`.
 */
export async function renderFlow(
  data: AppData,
  name: "NewThreadDraft" | "NewThreadProject",
  params: ParamListBase[string],
  appearance: Appearance = "dark",
): Promise<RenderResult> {
  const screen = name === "NewThreadDraft" ? NewThreadDraftScreen : NewThreadProjectScreen;
  const Sheet = createNativeStackNavigator({
    screens: { [name]: { screen, initialParams: params } },
  });
  const Root = createNativeStackNavigator({
    initialRouteName: "NewThread",
    screens: { NewThread: Sheet, Thread: ThreadProbe },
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
