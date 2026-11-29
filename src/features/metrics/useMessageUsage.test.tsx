import { act, render, screen } from "@testing-library/react-native";
import { messageCostLabel } from "@melonsmasher/noli-presentation/metrics";
import { Text } from "react-native";

import { AppDataContext, useGateway, type AppData } from "../../data";
import { settle } from "../../storage/testing/harness";
import { openGateway, sendGateway, start, tests } from "./__fixtures__/data-harness";
import { totals } from "./__fixtures__/usage";
import { useMessageUsage } from "./useMessageUsage";

afterAll(() => {
  for (const test of tests) test.dispose();
});

function Footer() {
  const usage = useMessageUsage("mac", "t1", "resp-1");
  return (
    <Text testID="footer">
      {usage === undefined ? "loading" : usage ? messageCostLabel(usage) : "none"}
    </Text>
  );
}

/** Stands in for Metrics or the Session sheet: the screen that holds the Gateway stream. */
function GatewayHolder() {
  useGateway("mac");
  return null;
}

function ui(data: AppData, holder: boolean) {
  return (
    <AppDataContext.Provider value={data}>
      <Footer />
      {holder ? <GatewayHolder /> : null}
    </AppDataContext.Provider>
  );
}

const batch = () => new Promise((resolve) => setTimeout(resolve, 80));

it("a footer mounted before any Gateway stream refetches when a later stream reports new totals", async () => {
  const { data, double, gatewayCalls } = await start();
  const messages = () => gatewayCalls.filter((request) => request.op === "usage.messages");
  const view = await render(ui(data, false));
  await act(async () => {
    await batch();
    await settle();
  });
  expect(messages()).toEqual([{ op: "usage.messages", thread_id: "t1", response_ids: ["resp-1"] }]);
  expect(screen.getByTestId("footer")).toHaveTextContent("$0.01");
  // The footer itself never opens the stream.
  expect(openGateway(double)).toEqual([]);

  // Metrics or the Session sheet opens the Gateway stream afterwards.
  await view.rerender(ui(data, true));
  await act(settle);
  const [streamId] = openGateway(double);
  expect(streamId).toBeDefined();
  for (const requests of [1, 2]) {
    await act(async () => {
      sendGateway(double, streamId!, {
        kind: "live",
        value: { updated_ms: requests, threads: [{ thread_id: "t1", totals: totals(requests) }] },
      });
      await settle();
      await batch();
      await settle();
    });
  }
  // The first snapshot and the change each refetch the mounted row.
  expect(messages().length).toBeGreaterThanOrEqual(2);
  await act(() => data.stop());
});
