import type { ThreadItem, ThreadSummary, TimelineItem } from "@melonsmasher/noli-contracts";

import type { StatusSnapshot } from "../../../../modules/noli-runtime";
import { createFacadeClient } from "../../../../modules/noli-runtime/src/client";
import { AppData } from "../../../data";
import type { Clock } from "../../../data/observable";
import { FacadeDouble } from "../../../data/testing/facade-double";
import { IDLE_LIVE } from "../../../storage/testing/fixtures";
import { ManualScheduler, settle, TestStorage } from "../../../storage/testing/harness";
import { assistant, item } from "./timeline";

class TestClock extends ManualScheduler implements Clock {
  frame(callback: () => void): void {
    callback();
  }
}

const stores: TestStorage[] = [];
// Registered by the suite that imports this module: its stores close after it.
afterAll(() => stores.forEach((store) => store.dispose()));

/** A started data layer on a test store, with machine "mac" paired, and its facade double. */
export async function startData(): Promise<{ data: AppData; double: FacadeDouble }> {
  const test = new TestStorage();
  stores.push(test);
  const double = new FacadeDouble();
  const status = { status: { instance_id: "phone-1" } } as unknown as StatusSnapshot;
  const data = new AppData({
    client: createFacadeClient(double.native),
    status: { latest: () => status, subscribe: () => () => undefined },
    openStorage: async () => ({ storage: await test.open(), discarded: null }),
    clock: new TestClock(),
    randomBytes: (count) => new Uint8Array(count).fill(7),
  });
  await data.start();
  await settle();
  return { data, double };
}

export function prompt(id: string, text: string): TimelineItem {
  return item(id, { kind: "prompt", delivery: "prompt", state: "sent", text, images: [] });
}

/** The server's snapshot of a thread, with the branch capability on its live state. */
export function threadSnapshot(thread: ThreadSummary, items: TimelineItem[]): ThreadItem {
  return {
    type: "snapshot",
    reason: "initial",
    snapshot: {
      thread,
      items,
      before: null,
      live: { ...IDLE_LIVE, capabilities: [...IDLE_LIVE.capabilities, "branch"] },
      position: 10,
    },
  };
}

/** A two-message conversation. */
export const threadItems = () => [
  prompt("p1", "Port the timeline."),
  item("a1", assistant([{ type: "text", text: "The timeline is ported." }])),
];
