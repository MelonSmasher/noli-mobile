/**
 * Test harness: the real AppData over SQLite (TestStorage) and the facade
 * double, with scripted machine states, plus onboarding's fake mesh port,
 * so Settings tests cross the real data boundary. One list of machines
 * drives both the facade's snapshot (the data layer) and the port's (the
 * node view). Rendering mounts the app's own ConnectionLogProvider. Test-only.
 */
import type {
  ConnectionState,
  PreferencesSnapshot,
  ServerInfo,
  StreamEnd,
} from "@melonsmasher/noli-contracts";
import { act, render, type RenderResult } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import {
  type MachineConnection,
  type MachinesSnapshot,
  type StatusSnapshot,
} from "../../../../modules/noli-runtime";
import { createFacadeClient } from "../../../../modules/noli-runtime/src/client";
import { BrandClockProvider } from "../../../brand";
import { SAFE_AREA_METRICS } from "../../../__render__/render-checks";
import { AppData } from "../../../data/app-data";
import { AppDataContext } from "../../../data/hooks";
import type { Clock } from "../../../data/observable";
import { FacadeDouble } from "../../../data/testing/facade-double";
import { ManualScheduler, settle, TestStorage } from "../../../storage/testing/harness";
import { ThemeProvider } from "../../../ui/theme";
import { fakePort, type FakePort } from "../../onboarding/__fixtures__/fake-port";
import { MeshPortProvider } from "../../onboarding/port";
import type { ConnectionLog } from "../connection-log";
import { ConnectionLogProvider, useConnectionLog } from "../ConnectionLogProvider";

/** The facade double's machine: the one its streams answer for. */
export const MAC = "mac";

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

export interface ScriptedMachine {
  readonly id: string;
  readonly label: string;
  readonly state: ConnectionState;
}

export interface SettingsData {
  readonly data: AppData;
  readonly double: FacadeDouble;
  readonly fake: FakePort;
  /** The mounted ConnectionLogProvider's log (throws before `renderWith`). */
  readonly log: ConnectionLog;
  /** `renderWith` hands the provider's log here. */
  attachLog(log: ConnectionLog | null): void;
  /** Wall time the log records with; tests move `clock.now`. */
  readonly clock: { now: number };
  /** Sets every paired machine and its connection, in both snapshots. */
  setMachines(machines: readonly ScriptedMachine[]): Promise<void>;
  /** Answers the latest `stream` open of the facade's machine with `item`. */
  sendItem(stream: "server" | "preferences", item: ServerInfo | PreferencesSnapshot): Promise<void>;
  /** Ends the latest `stream` open of the facade's machine (an `ended` envelope). */
  endStream(stream: "server" | "preferences", end: StreamEnd): Promise<void>;
  /** Machines asked to reconnect, in order. */
  readonly reconnects: string[];
  /** Runs the data layer's timers due within `ms` (draft saves, commits). */
  advance(ms: number): Promise<void>;
  stop(): Promise<void>;
}

/** The facade's `ConnectionState` as the runtime decodes it (client.ts). */
function decoded(state: ConnectionState): MachineConnection {
  switch (state.state) {
    case "connecting":
      return { state: "connecting", attempt: state.attempt, stage: state.stage };
    case "connected":
      return {
        state: "connected",
        method: state.session.method,
        serverId: state.server.server_id,
        sessionId: state.session.session_id,
        features: state.features ?? [],
      };
    case "reconnecting":
      return {
        state: "reconnecting",
        attempt: state.attempt,
        code: state.code,
        reason: state.reason,
        retryInMs: state.retry_in_ms,
      };
    case "failed":
      return { state: "failed", code: state.code, reason: state.reason };
  }
}

export async function startSettingsData(
  storage = new TestStorage(),
  limits: { readonly retryMs?: number } = {},
): Promise<SettingsData> {
  const double = new FacadeDouble();
  const clock = new TestClock();
  const fake = fakePort({ enabled: true, state: "online" });
  let revision = 1;
  let listed: readonly ScriptedMachine[] = [];
  const waiters: ((json: string) => void)[] = [];
  const reconnects: string[] = [];
  const json = () =>
    JSON.stringify({
      revision: String(revision),
      machines: listed.map((machine) => ({
        machine: { id: machine.id, label: machine.label, transport: { kind: "mesh" } },
        state: machine.state,
      })),
    });
  double.native.machines = async () => json();
  double.native.nextMachines = (after) => {
    if (Number(after) < revision) return Promise.resolve(json());
    const { promise, resolve } = Promise.withResolvers<string>();
    waiters.push(resolve);
    return promise;
  };
  double.native.reconnect = async (machineId) => {
    reconnects.push(machineId);
  };
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => ({ storage: await storage.open(), discarded: null }),
    clock,
    limits,
    randomBytes: (count) => new Uint8Array(count).fill(7),
    onError: () => undefined,
  });
  await data.start();
  await settle();
  const time = { now: Date.parse("2026-10-19T12:00:00Z") };
  let mounted: ConnectionLog | null = null;
  return {
    data,
    double,
    fake,
    get log() {
      if (!mounted) throw new Error("Render with renderWith first: the provider owns the log.");
      return mounted;
    },
    attachLog(log) {
      if (log) mounted = log;
    },
    clock: time,
    reconnects,
    async setMachines(machines) {
      listed = machines;
      revision += 1;
      for (const waiter of waiters.splice(0)) waiter(json());
      const snapshot: MachinesSnapshot = {
        revision: String(revision),
        machines: machines.map((machine) => ({
          id: machine.id,
          label: machine.label,
          connection: decoded(machine.state),
        })),
      };
      fake.setStatus({
        ...fake.port.latestStatus()!.status,
        servers: machines.map((machine, index) => ({
          instance_id: machine.id,
          peer_id: `n${index}`,
          name: machine.label,
        })),
      });
      await act(async () => {
        fake.setMachines(snapshot);
        await settle();
      });
    },
    async sendItem(stream, item) {
      await act(async () => {
        // The double only types thread and shell items; the envelope is the same.
        double.send(double.latest(stream), stream as "shell", [item as never]);
        await settle();
      });
    },
    async endStream(stream, end) {
      await act(async () => {
        double.end(double.latest(stream), end);
        await settle();
      });
    },
    async advance(ms) {
      await act(async () => {
        await clock.advance(ms);
        await settle();
      });
    },
    stop: () => data.stop(),
  };
}

/** Hands the mounted provider's log to the harness. */
function LogProbe({ harness }: { readonly harness: SettingsData }) {
  harness.attachLog(useConnectionLog());
  return null;
}

/** `children` over the harness: theme, safe area, port, data and the app's log provider. */
export function wrapped(
  harness: SettingsData,
  children: ReactNode,
  appearance: "light" | "dark" = "light",
) {
  return (
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance={appearance}>
        <BrandClockProvider reducedMotion>
          <MeshPortProvider value={harness.fake.port}>
            <AppDataContext.Provider value={harness.data}>
              <ConnectionLogProvider now={() => harness.clock.now}>
                <LogProbe harness={harness} />
                {children}
              </ConnectionLogProvider>
            </AppDataContext.Provider>
          </MeshPortProvider>
        </BrandClockProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

/** Lets SQLite reads (cached snapshots, the log) finish: they run on real I/O, not microtasks. */
export async function settleIo(): Promise<void> {
  await act(async () => {
    await settle();
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 50);
    await promise;
    await settle();
  });
}

/** Renders `children` over the harness (`wrapped`) and lets its first reads finish. */
export async function renderWith(
  harness: SettingsData,
  children: ReactNode,
  appearance: "light" | "dark" = "light",
): Promise<RenderResult> {
  const result = await render(wrapped(harness, children, appearance));
  await settleIo();
  return result;
}

export { settle };
