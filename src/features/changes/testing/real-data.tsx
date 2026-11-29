/**
 * Test harness: the real AppData over SQLite (TestStorage) and the facade
 * double, so Changes tests cross the real data boundary: the workspace and
 * thread streams, the journal for mutations, snapshots for the offline copy
 * and drafts for inserted context. The shape follows the new-thread
 * harness (`features/new-thread/testing/real-data.tsx`).
 * Test-only.
 */
import type {
  ThreadItem,
  ThreadSummary,
  UiCommand,
  UiCommandResult,
  WorkspaceState,
} from "@melonsmasher/noli-contracts";
import { act } from "@testing-library/react-native";

import type { StatusSnapshot } from "../../../../modules/noli-runtime";
import { createFacadeClient } from "../../../../modules/noli-runtime/src/client";
import { AppData } from "../../../data/app-data";
import type { Clock } from "../../../data/observable";
import { FacadeDouble } from "../../../data/testing/facade-double";
import { snapshot } from "../../../storage/testing/fixtures";
import { ManualScheduler, settle, TestStorage } from "../../../storage/testing/harness";

export const MACHINE = "mac";
export const THREAD = "t1";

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
  readonly storage: TestStorage;
  /** Answers for dispatched mutations, by command name; a missing one is a test bug. */
  readonly dispatches: Map<string, (command: UiCommand, expected: unknown) => Answer>;
  /** Answers for reads (`data.call`) by command name. */
  readonly reads: Map<string, (command: UiCommand) => Answer>;
  /** Commands admitted to the journal, in order, with the revision each carried. */
  admitted(): { command: UiCommand; expected: unknown }[];
  /** Reads made, in order. */
  read(): UiCommand[];
  /** Sends the thread's snapshot on its stream. */
  thread(summary: ThreadSummary): Promise<void>;
  /** Sends a workspace state on the latest workspace stream. */
  workspace(state: WorkspaceState): Promise<void>;
  /** The machine drops off (or comes back): the data layer sees its connection change. */
  setOnline(online: boolean): Promise<void>;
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

/**
 * Starts AppData on `storage` (a fresh one by default; pass one back for a
 * restart). `features` are the ones the machine grants (none by default).
 */
export async function startData(
  storage = new TestStorage(),
  options: { readonly online?: boolean; readonly features?: readonly string[] } = {},
): Promise<RealData> {
  const double = new FacadeDouble();
  const clock = new TestClock();
  const dispatches = new Map<string, (command: UiCommand, expected: unknown) => Answer>();
  const reads = new Map<string, (command: UiCommand) => Answer>();
  let online = options.online ?? true;
  const connected = double.machinesJson.bind(double);
  double.machinesJson = () => {
    const json = JSON.parse(connected()) as { machines: { state: Record<string, unknown> }[] };
    for (const machine of json.machines) {
      if (!online) {
        machine.state = {
          state: "reconnecting",
          attempt: 1,
          code: "transport",
          reason: "No route",
          retry_in_ms: 5000,
        };
      } else if (options.features) {
        machine.state = { ...machine.state, features: options.features };
      }
    }
    return JSON.stringify(json);
  };
  double.dispatchResult = () => {
    const [, call] = double.calls.filter((entry) => entry.kind === "dispatch").at(-1)!.payload as [
      unknown,
      { command: UiCommand; expected: unknown },
    ];
    const answer = dispatches.get(call.command.command);
    if (!answer) throw new Error(`No scripted answer for ${call.command.command}.`);
    return resolve(answer(call.command, call.expected));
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
    storage,
    dispatches,
    reads,
    admitted: () =>
      double.calls
        .filter((call) => call.kind === "admit")
        .map((call) => call.payload as { command: UiCommand; expected: unknown }),
    read: () =>
      double.calls
        .filter((call) => call.kind === "call")
        .map((call) => {
          const payload = call.payload as { command: UiCommand }; // the harness's own JSON.parse above
          return payload.command;
        }),
    thread: async (summary) => {
      await act(async () => {
        double.send(
          double.latest("thread", summary.id),
          "thread",
          [snapshot(summary, [], summary.revision) as ThreadItem],
          summary.revision,
        );
        await settle();
      });
    },
    workspace: async (state) => {
      await act(async () => {
        // The double's `send` is typed for durable streams; the envelope shape is the same.
        double.send(double.latest("workspace", state.thread_id), "workspace" as "thread", [
          state as unknown as ThreadItem,
        ]);
        await settle();
      });
    },
    setOnline: async (next) => {
      online = next;
      await act(async () => {
        double.changeServer(double.serverId);
        await settle();
      });
    },
    stop: () => data.stop(),
  };
}

export { settle };
