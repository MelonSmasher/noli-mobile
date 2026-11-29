import { act, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SAFE_AREA_METRICS } from "../../__render__/render-checks";
import { BrandClockProvider } from "../../brand";
import { AppDataContext, type AppData } from "../../data";
import { snapshot, threadSummary } from "../../storage/testing/fixtures";
import { settle } from "../../storage/testing/harness";
import { ThemeProvider } from "../../ui/theme";
import { SessionSheetScreen } from "./SessionSheet";
import { disconnect, openGateway, sendGateway, start, tests } from "./__fixtures__/data-harness";
import { totals, usd } from "./__fixtures__/usage";
import type { FacadeDouble } from "../../data/testing/facade-double";

/** The thread's stream reports its snapshot (live state without a model: priced by the ledger). */
async function threadLive(double: FacadeDouble) {
  await act(async () => {
    double.send(
      double.latest("thread", "t1"),
      "thread",
      [snapshot(threadSummary("t1", 1), [], 1)],
      1,
    );
    await settle();
  });
}

let mockVisible = true;
jest.mock("../../navigation/useRouteVisible", () => ({ useRouteVisible: () => mockVisible }));
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual("@react-navigation/native"),
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));

afterAll(() => {
  for (const test of tests) test.dispose();
});

function ui(data: AppData, machine = "mac") {
  return (
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider appearance="dark">
        <BrandClockProvider reducedMotion>
          <AppDataContext.Provider value={data}>
            <SessionSheetScreen route={{ params: { machine, thread: "t1" } } as never} />
          </AppDataContext.Provider>
        </BrandClockProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

beforeEach(() => {
  mockVisible = true;
});

it("shows the thread's combined Gateway cost and holds the stream only while visible", async () => {
  const { data, double } = await start();
  const view = await render(ui(data));
  await act(settle);
  await threadLive(double);
  const [streamId] = openGateway(double);
  expect(streamId).toBeDefined();
  await act(async () => {
    sendGateway(double, streamId!, {
      kind: "live",
      value: {
        updated_ms: 1,
        threads: [
          {
            thread_id: "t1",
            totals: totals(1, { api_charges_usd: usd(1.25), subscription_value_usd: usd(2) }),
          },
          { thread_id: "t2", totals: totals(1, { api_charges_usd: usd(99) }) },
        ],
      },
    });
    await settle();
  });
  expect(screen.getByTestId("session.cost")).toHaveTextContent("$3.25");
  expect(screen.getByText("API = $1.25 / Plan = $2.00")).toBeTruthy();

  mockVisible = false;
  await view.rerender(ui(data));
  await act(settle);
  expect(openGateway(double)).toEqual([]);
  await act(() => data.stop());
});

it("an unpaired machine shows where the thread lives and opens nothing", async () => {
  const { data, double } = await start();
  await render(ui(data, "elsewhere"));
  await act(settle);
  expect(screen.getByTestId("session.unavailable")).toBeTruthy();
  expect(openGateway(double)).toEqual([]);
  await act(() => data.stop());
});

it("after a disconnect the sheet keeps the last known totals, dated, never as current", async () => {
  const { data, double } = await start();
  await render(ui(data));
  await act(settle);
  await threadLive(double);
  const [streamId] = openGateway(double);
  await act(async () => {
    sendGateway(double, streamId!, {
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
    });
    await settle();
  });
  expect(screen.getByTestId("session.cost")).toHaveTextContent("$3.25");
  await act(async () => {
    disconnect(double);
    await settle();
  });
  // Never steps back to "—", and never presented as live.
  expect(screen.getByTestId("session.cost")).toHaveTextContent("$3.25");
  expect(screen.getByText("The machine is offline. Last known · just now.")).toBeTruthy();
  await act(() => data.stop());
});

/** What the row shows and what it says, from the same render. */
function costRow() {
  const shown = screen.getByTestId("session.cost").props.children as string;
  const label = screen.getByTestId("session.cost.row").props.accessibilityLabel as string;
  return { shown, label };
}

it("the Cost row says what it shows, in every state", async () => {
  const { data, double } = await start();
  await render(ui(data));
  await act(settle);
  const states: { shown: string; label: string }[] = [costRow()];
  await threadLive(double);
  states.push(costRow());
  const [streamId] = openGateway(double);
  const ledger = (api: number) =>
    act(async () => {
      sendGateway(double, streamId!, {
        kind: "live",
        value: {
          updated_ms: api,
          threads: [
            {
              thread_id: "t1",
              totals: totals(1, { api_charges_usd: usd(api), subscription_value_usd: usd(0) }),
            },
          ],
        },
      });
      await settle();
    });
  await ledger(3188.4);
  states.push(costRow());
  await act(async () => {
    disconnect(double);
    await settle();
  });
  states.push(costRow());
  expect(states.map((state) => state.shown)).toEqual([
    "Loading…",
    "Loading…",
    "$3,188.40",
    "$3,188.40",
  ]);
  for (const { shown, label } of states) expect(label.startsWith(`Cost: ${shown}`)).toBe(true);
  await act(() => data.stop());
});

it("a pause after a known cost keeps it, marked last known, instead of '—'", async () => {
  const { data, double, setForeground } = await start();
  await render(ui(data));
  await act(settle);
  await threadLive(double);
  const [streamId] = openGateway(double);
  await act(async () => {
    sendGateway(double, streamId!, {
      kind: "live",
      value: {
        updated_ms: 1,
        threads: [
          {
            thread_id: "t1",
            totals: totals(1, { api_charges_usd: usd(3188.4), subscription_value_usd: usd(0) }),
          },
        ],
      },
    });
    await settle();
  });
  expect(costRow().shown).toBe("$3,188.40");
  // Backgrounding pauses every stream; the sheet's figures stop being current.
  await act(async () => {
    setForeground(false);
    await settle();
  });
  expect(costRow().shown).toBe("$3,188.40");
  expect(
    screen.getByText("Last known · just now. Waiting for the session to report again."),
  ).toBeTruthy();
  expect(costRow().label).not.toContain("not known");
  await act(() => data.stop());
});

it("reads as loading, not unavailable, while the session's stream has not reported yet", async () => {
  const { data } = await start();
  await render(ui(data));
  await act(settle);
  for (const field of ["cost", "rate", "model", "effort"]) {
    expect(screen.getByTestId(`session.${field}`)).toHaveTextContent(/^Loading…/);
  }
  expect(screen.queryByText(/unavailable/i)).toBeNull();
  await act(() => data.stop());
});

it("a Gateway stream that sends accounts first keeps the cost loading until usage arrives", async () => {
  const { data, double } = await start();
  await render(ui(data));
  await act(settle);
  await threadLive(double);
  const shown = [costRow().shown];
  const [streamId] = openGateway(double);
  await act(async () => {
    sendGateway(double, streamId!, { kind: "accounts", value: [] });
    await settle();
  });
  shown.push(costRow().shown);
  await act(async () => {
    sendGateway(double, streamId!, {
      kind: "live",
      value: {
        updated_ms: 1,
        threads: [
          {
            thread_id: "t1",
            totals: totals(1, { api_charges_usd: usd(3188.4), subscription_value_usd: usd(0) }),
          },
        ],
      },
    });
    await settle();
  });
  shown.push(costRow().shown);
  expect(shown).toEqual(["Loading…", "Loading…", "$3,188.40"]);
  await act(() => data.stop());
});

it("a replaced server never shows the old server's figures as last known", async () => {
  const { data, double } = await start();
  await render(ui(data));
  await act(settle);
  await threadLive(double);
  const [streamId] = openGateway(double);
  await act(async () => {
    sendGateway(double, streamId!, {
      kind: "live",
      value: {
        updated_ms: 1,
        threads: [
          {
            thread_id: "t1",
            totals: totals(1, { api_charges_usd: usd(3188.4), subscription_value_usd: usd(0) }),
          },
        ],
      },
    });
    await settle();
  });
  expect(costRow().shown).toBe("$3,188.40");
  // The machine now answers as another server (reset or reinstalled).
  await act(async () => {
    double.changeServer("srv-2");
    await settle();
  });
  expect(costRow().shown).toBe("Loading…");
  expect(screen.queryByText(/Last known/)).toBeNull();
  await act(() => data.stop());
});
