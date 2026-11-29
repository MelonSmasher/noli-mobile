import type { StatusSnapshot } from "../../../modules/noli-runtime";
import { createFacadeClient } from "../../../modules/noli-runtime/src/client";
import type { NoliRuntimeNativeModule } from "../../../modules/noli-runtime/src/native";
import { createTerminalHost } from "../../../modules/noli-runtime/src/terminal";
import { AppData } from "../../data";
import type { Clock } from "../../data/observable";
import { FacadeDouble } from "../../data/testing/facade-double";
import { ManualScheduler, settle, TestStorage } from "../../storage/testing/harness";
import { TerminalController } from "./controller";
import { XtermSurface } from "./testing/xterm-surface";

// The terminal through the app's real data layer (AppData, ServerSession,
// RawSlot and the facade client) down to the native boundary, which a
// scripted facade plays: what production does when the stream can't open or
// the consumer stops.

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

interface Terminal {
  readonly double: FacadeDouble;
  readonly controller: TerminalController;
  readonly data: AppData;
  /** Terminal commands the facade received, by name. */
  readonly commands: string[];
}

const storages: TestStorage[] = [];
const datas: AppData[] = [];

afterAll(() => {
  for (const storage of storages) storage.dispose();
});

afterEach(async () => {
  for (const data of datas.splice(0)) await data.stop?.();
});

const UNSUPPORTED = JSON.stringify({
  class: "capability",
  code: "feature.unsupported",
  message: "The server does not offer terminal.stream.",
  correlation_id: "c-1",
  retry: { kind: "never" },
});

async function terminal(options: { streamUnsupported?: boolean } = {}): Promise<Terminal> {
  const double = new FacadeDouble();
  const commands: string[] = [];
  // The facade's terminal commands: one PTY, writes admitted, polls answered.
  const native: NoliRuntimeNativeModule = {
    ...double.native,
    call: async (machine, json) => {
      const call = JSON.parse(json) as {
        command: { command: string; sequence?: string; after?: string };
      };
      const name = call.command.command;
      if (!name.startsWith("terminal.")) return double.native.call(machine, json);
      commands.push(name);
      switch (name) {
        case "terminal.open":
          return JSON.stringify({
            command: name,
            result: { terminal_id: "term-1", shell_mark: "secret" },
          });
        case "terminal.read":
          return JSON.stringify({
            command: name,
            result: {
              data: "",
              exited: false,
              input_sequence: "0",
              offset: call.command.after ?? "0",
            },
          });
        default:
          return JSON.stringify({ command: name, result: null });
      }
    },
    openStream: async (machine, request, from) => {
      if (
        options.streamUnsupported &&
        (JSON.parse(request) as { stream: string }).stream === "terminal"
      ) {
        throw Object.assign(new Error(UNSUPPORTED), { code: "client_error" });
      }
      return double.native.openStream(machine, request, from);
    },
  };
  const test = new TestStorage();
  storages.push(test);
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => ({ storage: await test.open(), discarded: null }),
    clock: new TestClock(),
    limits: {},
    randomBytes: (count) => new Uint8Array(count).fill(7),
    onError: () => undefined,
  });
  datas.push(data);
  await data.start();
  await settle();
  const controller = new TerminalController({
    machineId: double.machineId,
    threadId: "t1",
    host: createTerminalHost(data),
    surface: new XtermSurface(40, 6),
    cols: 40,
    rows: 6,
    mode: "always",
    shellIntegration: true,
  });
  void controller.start();
  await settle();
  return { double, controller, data, commands };
}

const terminalOpens = (double: FacadeDouble) =>
  double.opens.filter((open) => (open.request as { stream: string }).stream === "terminal");

/** Advances the session's reopen and poll timers (fake), letting the data layer's promises run. */
async function wait(ms: number) {
  await jest.advanceTimersByTimeAsync(ms);
  await settle();
}

beforeEach(() => {
  // settle() runs on real setImmediate turns; timers are the session's.
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
});

afterEach(() => {
  jest.useRealTimers();
});

test("a server without the terminal stream falls back to polling through the data layer", async () => {
  const { controller, commands } = await terminal({ streamUnsupported: true });
  await wait(200);
  expect(controller.state.legacy).toBe(true);
  expect(controller.state.status).not.toBe("failed");
  expect(commands.filter((name) => name === "terminal.read").length).toBeGreaterThan(1);
});

test("a stopped consumer shows as a lost connection and the stream reopens where it left off", async () => {
  const { double, controller } = await terminal();
  const [first] = terminalOpens(double);
  expect(first).toBeDefined();
  // The facade delivers the opening snapshot of the PTY, then its consumer stops.
  double.send(
    first!.streamId,
    "terminal" as "thread",
    [
      { type: "reset", reason: "initial", offset: 2, data: "$ " },
      {
        type: "input",
        accepted: 0,
        delivered: 0,
        settled: 0,
        muted: 0,
        discipline: { canonical: true, echo: true, echo_erase: true, erase: 127 },
      },
    ] as never,
    2,
  );
  await settle();
  expect(controller.state.status).toBe("live");
  double.stopConsumer();
  await settle();
  expect(controller.state.status).toBe("reconnecting");
  await wait(1100);
  const reopened = terminalOpens(double).at(-1)!;
  expect(reopened).not.toBe(first);
  expect(reopened.request).toEqual({ stream: "terminal", terminal_id: "term-1", after: null });
  expect(reopened.from).toEqual({ server_id: double.serverId, after: "2" });
});
