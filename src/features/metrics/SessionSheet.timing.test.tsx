import type { LiveState, ThreadItem } from "@melonsmasher/noli-contracts";
import { act, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../__render__/render-checks";
import { BrandClockProvider } from "../../brand";
import { AppDataContext, useThread, type AppData } from "../../data";
import { IDLE_LIVE, snapshot, threadSummary } from "../../storage/testing/fixtures";
import { settle } from "../../storage/testing/harness";
import { ThemeProvider } from "../../ui/theme";
import { SessionSheetScreen } from "./SessionSheet";
import { sendGateway, start, tests } from "./__fixtures__/data-harness";
import { totals, usd } from "./__fixtures__/usage";

jest.mock("../../navigation/useRouteVisible", () => ({ useRouteVisible: () => true }));
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual("@react-navigation/native"),
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));

afterAll(() => {
  for (const test of tests) test.dispose();
});

/** Mesh round trips the scripted server takes to answer a newly opened stream (test clock). */
const THREAD_LATENCY_MS = 1_200;
const GATEWAY_LATENCY_MS = 2_000;
const STEP_MS = 100;
const HORIZON_MS = 3_000;

const LIVE: LiveState = {
  ...IDLE_LIVE,
  statuses: [{ key: "noli.context-limit", text: "160000" }],
  session: {
    activity: "idle",
    context: { tokens: 50_000, window: 200_000, percent: 25 },
    model: { id: "noli-auto", name: "Noli Auto" },
    thinking: "high",
    tokens_per_second: 30,
  } as LiveState["session"],
};

/**
 * Stands in for ConversationScreen: it holds the thread while focused, as
 * the real one does with `useThread(…, { enabled: useIsFocused() })`.
 * Pushing the Session sheet unfocuses it in the same render.
 */
function Conversation({ focused }: { readonly focused: boolean }) {
  useThread("mac", "t1", { enabled: focused });
  return null;
}

function ui(data: AppData, sheetOpen: boolean) {
  return (
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance="dark">
        <BrandClockProvider reducedMotion>
          <AppDataContext.Provider value={data}>
            <Conversation focused={!sheetOpen} />
            {sheetOpen ? (
              <SessionSheetScreen route={{ params: { machine: "mac", thread: "t1" } } as never} />
            ) : null}
          </AppDataContext.Provider>
        </BrandClockProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const text = (testID: string) => {
  const node = screen.getByTestId(testID);
  const children = node.props.children as unknown;
  return Array.isArray(children) ? children.join("") : String(children);
};

it("shows what the open thread already has on the first frame; the ledger loads, never 'unavailable'", async () => {
  const { data, double, clock } = await start();
  // The scripted server answers each newly opened stream one mesh round trip later.
  const open = double.native.openStream;
  double.native.openStream = async (machine, request, from) => {
    const streamId = await open(machine, request, from);
    const parsed = JSON.parse(request) as { stream: string };
    if (parsed.stream === "thread") {
      const initial = snapshot(threadSummary("t1", 1), [], 1);
      if (initial.type !== "snapshot") throw new Error("snapshot fixture");
      const items: ThreadItem[] = [{ ...initial, snapshot: { ...initial.snapshot, live: LIVE } }];
      clock.setTimeout(() => double.send(streamId, "thread", items, 1), THREAD_LATENCY_MS);
    }
    if (parsed.stream === "gateway") {
      clock.setTimeout(
        () =>
          sendGateway(double, streamId, {
            kind: "live",
            value: {
              updated_ms: 1,
              threads: [
                {
                  thread_id: "t1",
                  totals: totals(1, { api_charges_usd: usd(1.25), subscription_value_usd: usd(2) }),
                },
              ],
            },
          }),
        GATEWAY_LATENCY_MS,
      );
    }
    return streamId;
  };

  // The conversation is on screen and its stream is live.
  const view = await render(ui(data, false));
  await act(() => clock.advance(THREAD_LATENCY_MS));
  const threadOpens = () =>
    double.opens.filter((entry) => (entry.request as { stream: string }).stream === "thread")
      .length;
  expect(threadOpens()).toBe(1);

  // Push the sheet: the conversation releases the thread as the sheet takes it.
  await view.rerender(ui(data, true));
  const seen: Record<"model" | "effort" | "cost", { first: number | null; values: Set<string> }> = {
    model: { first: null, values: new Set() },
    effort: { first: null, values: new Set() },
    cost: { first: null, values: new Set() },
  };
  const expected = { model: "Noli Auto", effort: "High", cost: "$3.25" };
  for (let at = 0; at <= HORIZON_MS; at += STEP_MS) {
    for (const field of ["model", "effort", "cost"] as const) {
      const value = text(`session.${field}`);
      seen[field].values.add(value);
      if (seen[field].first === null && value === expected[field]) seen[field].first = at;
    }
    await act(() => clock.advance(STEP_MS));
  }
  // Time from opening the sheet to each figure (test clock, ms), and what
  // each read before it: loading, never unavailable.
  const shownBefore = (field: keyof typeof seen) =>
    [...seen[field].values].filter((value) => value !== expected[field]);
  expect({
    model: { at: seen.model.first, before: shownBefore("model") },
    effort: { at: seen.effort.first, before: shownBefore("effort") },
    cost: { at: seen.cost.first, before: shownBefore("cost") },
  }).toEqual({
    model: { at: 0, before: [] },
    effort: { at: 0, before: [] },
    cost: { at: GATEWAY_LATENCY_MS, before: ["Loading…"] },
  });
  // The handoff kept the thread's stream: nothing was reopened.
  expect(threadOpens()).toBe(1);
  await act(async () => {
    await settle();
    await data.stop();
  });
});
