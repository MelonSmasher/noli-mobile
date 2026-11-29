import type { UiCommand } from "@melonsmasher/noli-contracts";

import {
  createTerminalHost,
  type TerminalTransport,
} from "../../../modules/noli-runtime/src/terminal";
import { GRID_WAIT_MS } from "./controller";
import { TerminalStore } from "./store";
import { FakeTerminalServer } from "./testing/fake-server";
import { XtermSurface } from "./testing/xterm-surface";

// The PTY opens at the grid the native view measured, never
// at a placeholder size it is then resized from.

async function settle(ms = 0) {
  await jest.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const sized = (server: FakeTerminalServer) =>
  server.commands
    .filter((command): command is Extract<UiCommand, { cols: number }> => "cols" in command)
    .map((command) => [command.command, command.cols, command.rows]);

function opened(transport?: (server: FakeTerminalServer) => TerminalTransport) {
  const server = new FakeTerminalServer();
  const store = new TerminalStore();
  const surfaces: XtermSurface[] = [];
  const tab = store.open("mac", "t1", {
    host: createTerminalHost(transport ? transport(server) : server),
    cols: 80,
    rows: 24,
    mode: "adaptive",
    shellIntegration: true,
    surface: (cols, rows) => {
      const surface = new XtermSurface(cols, rows);
      surfaces.push(surface);
      return surface;
    },
  });
  return { server, store, controller: tab.controller, surfaces };
}

test("the shell starts at the view's measured grid, with no resize after it", async () => {
  const { server, controller } = opened();
  await settle(500);
  // Until the view has laid out, nothing reaches the server.
  expect(server.commands).toEqual([]);
  expect(controller.state.status).toBe("starting");
  controller.resize(50, 21);
  await settle(500);
  expect(sized(server)).toEqual([["terminal.open", 50, 21]]);
  expect(server.streamsOpened).toHaveLength(1);
});

test("a grid equal to the placeholder still starts the shell", async () => {
  const { server, controller } = opened();
  controller.resize(80, 24);
  await settle(500);
  expect(sized(server)).toEqual([["terminal.open", 80, 24]]);
});

test("a later fit resizes the PTY, and a restart reopens at the current grid", async () => {
  const { server, controller } = opened();
  controller.resize(50, 21);
  await settle();
  server.emit([{ type: "reset", reason: "initial", offset: 2, data: "$ " }]);
  await settle();
  // The keyboard hides: more rows.
  controller.resize(50, 38);
  await settle(100);
  expect(sized(server)).toEqual([
    ["terminal.open", 50, 21],
    ["terminal.resize", 50, 38],
  ]);
  await controller.restart();
  await settle();
  expect(sized(server).at(-1)).toEqual(["terminal.open", 50, 38]);
});

test("a shell started wider than the renderer leaves zsh's PROMPT_SP marker on screen", () => {
  // Why the placeholder size garbled a phone's screen: zsh ends unfinished
  // output with a reverse "%", COLUMNS-1 spaces and "\r \r", which erases the
  // marker only when COLUMNS is the terminal's width.
  const promptSp = (columns: number) => `\x1b[7m%\x1b[27m${" ".repeat(columns - 1)}\r \r`;
  const visible = (columns: number) => {
    const surface = new XtermSurface(50, 6);
    surface.feed(promptSp(columns));
    const text = surface.visibleText();
    surface.dispose();
    return text.includes("%");
  };
  expect(visible(50)).toBe(false);
  expect(visible(80)).toBe(true);
});

test("a view that never reports a grid gets a shell after GRID_WAIT_MS, said on screen, resized later", async () => {
  const { server, controller } = opened();
  expect(controller.state).toMatchObject({ status: "starting", waitingForGrid: true });
  await settle(GRID_WAIT_MS - 1);
  expect(server.commands).toEqual([]);
  await settle(1);
  expect(sized(server)).toEqual([["terminal.open", 80, 24]]);
  expect(controller.state).toMatchObject({ waitingForGrid: false, unmeasured: true });
  server.emit([{ type: "reset", reason: "initial", offset: 2, data: "$ " }]);
  await settle();
  expect(controller.state.status).toBe("live");
  // The grid arrives late: the same shell is resized, and the notice goes.
  controller.resize(50, 21);
  await settle(100);
  expect(sized(server)).toEqual([
    ["terminal.open", 80, 24],
    ["terminal.resize", 50, 21],
  ]);
  expect(server.commands.filter((command) => command.command === "terminal.open")).toHaveLength(1);
  expect(controller.state.unmeasured).toBe(false);
});

test("restart before the first grid keeps waiting and opens one shell at the grid", async () => {
  const { server, controller } = opened();
  await controller.restart();
  await settle(100);
  expect(server.commands).toEqual([]);
  expect(controller.state).toMatchObject({ status: "starting", waitingForGrid: true });
  controller.resize(50, 21);
  await settle(GRID_WAIT_MS * 2);
  expect(sized(server)).toEqual([["terminal.open", 50, 21]]);
  expect(server.streamsOpened).toHaveLength(1);
});

test("input before the first grid is sent, in order, once the shell opens", async () => {
  const { server, controller } = opened();
  controller.type("ls");
  controller.key("tab");
  controller.type("\r");
  controller.paste("x");
  await settle(100);
  expect(server.commands).toEqual([]);
  controller.resize(50, 21);
  await settle();
  server.emit([
    { type: "reset", reason: "initial", offset: 2, data: "$ " },
    FakeTerminalServer.input(0),
  ]);
  await settle(100);
  expect(server.received("term-1")).toBe("ls\t\rx");
  // Ctrl+C before a shell exists discards what was typed for it.
  const other = opened();
  other.controller.type("rm");
  other.controller.type("\x03");
  other.controller.resize(50, 21);
  await settle();
  other.server.emit([
    { type: "reset", reason: "initial", offset: 2, data: "$ " },
    FakeTerminalServer.input(0),
  ]);
  await settle(100);
  expect(other.server.received("term-1")).toBe("");
});

test("early input is refused whole once it would pass the 256 KiB queue", async () => {
  const { server, controller } = opened();
  const paste = "a".repeat(200 * 1024);
  expect(controller.paste(paste).kind).toBe("send");
  expect(controller.state.warning).toBe("");
  controller.paste(paste.replaceAll("a", "b"));
  // Refused at once, not when the shell opens.
  expect(controller.state.warning).toMatch(/not sent/);
  controller.type("c");
  expect(controller.state.warning).toBe("");
  controller.resize(50, 21);
  await settle();
  server.emit([
    { type: "reset", reason: "initial", offset: 2, data: "$ " },
    FakeTerminalServer.input(0),
  ]);
  await settle(100);
  expect(server.received("term-1")).toBe(`${paste}c`);
});

test("Ctrl+C while terminal.open is in flight discards the early input", async () => {
  const gate = Promise.withResolvers<void>();
  const { server, controller } = opened((fake) => ({
    streams: fake.streams,
    call: async (machineId, call) => {
      if (call.command.command === "terminal.open") await gate.promise;
      return fake.call(machineId, call);
    },
  }));
  controller.type("rm -rf build\r");
  controller.resize(50, 21);
  await settle();
  // The grid started the session; its PTY is still opening.
  expect(controller.state.status).toBe("starting");
  controller.type("\x03");
  gate.resolve();
  await settle();
  server.emit([
    { type: "reset", reason: "initial", offset: 2, data: "$ " },
    FakeTerminalServer.input(0),
  ]);
  await settle(100);
  expect(server.received("term-1")).toBe("");
  // Input after the PTY opened reaches it.
  controller.type("ls\r");
  await settle(100);
  expect(server.received("term-1")).toBe("ls\r");
});

test("restart while terminal.open is in flight discards the input queued for the old shell", async () => {
  const gates: PromiseWithResolvers<void>[] = [];
  const { server, controller } = opened((fake) => ({
    streams: fake.streams,
    call: async (machineId, call) => {
      if (call.command.command === "terminal.open") {
        const gate = Promise.withResolvers<void>();
        gates.push(gate);
        await gate.promise;
      }
      return fake.call(machineId, call);
    },
  }));
  controller.type("make deploy\r");
  controller.resize(50, 21);
  await settle();
  expect(gates).toHaveLength(1);
  const restarted = controller.restart();
  await settle();
  expect(gates).toHaveLength(2);
  // The old open answers late, then the new one.
  gates[0]!.resolve();
  gates[1]!.resolve();
  await restarted;
  await settle();
  server.emit([
    { type: "reset", reason: "initial", offset: 2, data: "$ " },
    FakeTerminalServer.input(0),
  ]);
  await settle(100);
  expect(server.received("term-1")).toBe("");
  expect(server.received("term-2")).toBe("");
  controller.type("ls\r");
  await settle(100);
  expect(server.received("term-2")).toBe("ls\r");
});
