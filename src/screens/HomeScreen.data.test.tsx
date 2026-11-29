import type { ServerInfo } from "@melonsmasher/noli-contracts";
import { act, screen, within } from "@testing-library/react-native";

import { approvalView, ISSUE, SUBJECT } from "../features/tasks/__fixtures__/forge";
import { NOLI_MOBILE, serverInfo } from "../features/tasks/__fixtures__/session";
import {
  layOut,
  publishProject,
  publishServerInfo,
  renderScreen,
  settle,
  startData,
  type RealData,
} from "../features/tasks/testing/real-data";
import { HomeScreen } from "./HomeScreen";

// Regression: the forge-approval banner sat in Home's root
// view, outside the inbox list. Under the transparent iOS 26 header the root
// starts at the top of the window, so a waiting approval drew under the status
// bar and the header. The list insets its content below the header
// (contentInsetAdjustmentBehavior "automatic"); the banner heads that content.

let real: RealData | null = null;
afterEach(async () => {
  await real?.stop();
  real = null;
});

/** The server info with one live forge approval on the machine's own server. */
function withApproval(): ServerInfo {
  return {
    ...serverInfo(),
    forge_approval_inputs: [
      {
        created_ms: 1_800_000_000_000,
        subject: SUBJECT,
        body: {
          kind: "input",
          request_id: "forge-approval:op-1",
          title: "Approve forge change",
          prompt: {
            kind: "forge_approval",
            approval: approvalView(
              { kind: "issue", mutation: { action: "comment", body: "Ship it" } },
              ISSUE,
              "low_impact",
            ),
          },
          state: "live",
          answer: null,
        },
      },
    ],
  } as ServerInfo;
}

async function openHome(info: ServerInfo) {
  real = await startData();
  await renderScreen(real.data, HomeScreen as never, {});
  await publishProject(real, NOLI_MOBILE);
  await publishServerInfo(real, info);
  await layOut("inbox.list");
  await act(async () => {
    for (let round = 0; round < 4; round++) await settle();
  });
}

describe("Home's forge-approval banner", () => {
  it("heads the inbox list, which insets it below the header", async () => {
    await openHome(withApproval());
    const banner = screen.getByTestId("home.forgeApprovals");
    expect(screen.getByText("1 forge write is waiting for approval")).toBeOnTheScreen();
    const list = screen.getByTestId("inbox.list");
    expect(list.props.contentInsetAdjustmentBehavior).toBe("automatic");
    expect(within(list).getByTestId("home.forgeApprovals")).toBe(banner);
  });

  it("is absent while nothing waits", async () => {
    await openHome(serverInfo());
    expect(screen.getByTestId("inbox.list")).toBeOnTheScreen();
    expect(screen.queryByTestId("home.forgeApprovals")).toBeNull();
  });
});
