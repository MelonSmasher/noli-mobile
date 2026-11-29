import type { GatewayItem, GatewayRequest, ShellItem } from "@melonsmasher/noli-contracts";

import type { StatusSnapshot } from "../../../../modules/noli-runtime";
import { createFacadeClient } from "../../../../modules/noli-runtime/src/client";
import { AppData } from "../../../data";
import { FacadeDouble } from "../../../data/testing/facade-double";
import { ManualScheduler, settle, TestStorage } from "../../../storage/testing/harness";
import { NOW, account, overview, point, row, totals, window as quotaWindow } from "./usage";

/** Test harness only: the real data layer over a scripted facade that answers Gateway reads. */
class TestClock extends ManualScheduler {
  /** Like requestAnimationFrame, never inside the render that changed a value. */
  frame(callback: () => void): void {
    queueMicrotask(callback);
  }
}

export const tests: TestStorage[] = [];

/** Answers Gateway reads the way a real server would for one machine. */
function answer(request: GatewayRequest): unknown {
  switch (request.op) {
    case "usage.overview":
      return overview({
        quota: [
          account({
            windows: [
              quotaWindow({ observed_ms: Date.now() - 60_000, resets_ms: Date.now() + 3_600_000 }),
            ],
          }),
        ],
      });
    case "usage.series":
      return [point(NOW - 86_400_000, 4)];
    case "usage.breakdown":
      return request.by === "machine"
        ? [row("srv-1", "Studio", 40)]
        : [row("opus", "Claude Opus", 40)];
    case "usage.projects":
      return [];
    case "usage.messages":
      return request.response_ids.map((response_id) => ({
        response_id,
        model_label: "Claude Opus",
        totals: totals(1),
      }));
    default:
      throw new Error(`unexpected ${request.op}`);
  }
}

export async function start(read: (request: GatewayRequest) => unknown = answer) {
  const test = new TestStorage();
  tests.push(test);
  const clock = new TestClock();
  const double = new FacadeDouble();
  const gatewayCalls: GatewayRequest[] = [];
  double.native.call = async (_machine, call) => {
    const parsed = JSON.parse(call) as { command: { command: string; request?: GatewayRequest } };
    if (parsed.command.command !== "gateway" || !parsed.command.request) {
      return JSON.stringify({ command: "threads.history", result: { items: [], before: null } });
    }
    gatewayCalls.push(parsed.command.request);
    return JSON.stringify({
      command: "gateway",
      result: { op: parsed.command.request.op, result: read(parsed.command.request) },
    });
  };
  const listeners: ((active: boolean) => void)[] = [];
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => ({ storage: await test.open(), discarded: null }),
    lifecycle: {
      subscribe: (listener) => {
        listeners.push(listener);
        return () => undefined;
      },
    },
    clock,
    randomBytes: (count) => new Uint8Array(count).fill(7),
    onError: () => undefined,
  });
  await data.start();
  await settle();
  const setForeground = (active: boolean) => {
    for (const listener of listeners) listener(active);
  };
  return { data, double, gatewayCalls, setForeground, clock };
}

export const gatewayStreams = (double: FacadeDouble) =>
  double.opens
    .filter((open) => (open.request as { stream: string }).stream === "gateway")
    .map((open) => open.streamId);

/** Gateway streams opened and not closed since. */
export const openGateway = (double: FacadeDouble) =>
  gatewayStreams(double).filter((id) => !double.closes.includes(id));

/** Delivers one Gateway latest-state item on `streamId` (the double types only thread and shell). */
export function sendGateway(double: FacadeDouble, streamId: string, item: GatewayItem): void {
  const gateway = "gateway" as "shell";
  double.send(streamId, gateway, [item as unknown as ShellItem]);
}

/** The double's machine drops its connection (reconnecting), as a sleeping host does. */
export function disconnect(double: FacadeDouble): void {
  const machine = { id: double.machineId, label: "Studio", transport: { kind: "mesh" } };
  double.machinesJson = () =>
    JSON.stringify({
      revision: "99",
      machines: [
        {
          machine,
          state: {
            state: "reconnecting",
            code: "timeout",
            reason: "Timed out",
            retry_in_ms: "1000",
          },
        },
      ],
    });
  // Bumps the double's revision so the data layer reads the new state.
  double.changeServer(double.serverId);
}
