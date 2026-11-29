import type {
  ForgeApprovalView,
  ForgeMutationPayload,
  UiCommand,
} from "@melonsmasher/noli-contracts";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { approvalView, ISSUE, REVIEW, run, SUBJECT } from "./__fixtures__/forge";
import { TasksClient } from "./client";
import { ApprovalScreen } from "./screens/ApprovalScreen";
import { MACHINE, renderScreen, settle, startData, type RealData } from "./testing/real-data";

const MERGE: ForgeMutationPayload = {
  kind: "merge",
  action: { head_sha: "a".repeat(40), target_ref: "main", method: "squash", mode: "merge" },
};

let real: RealData | null = null;
afterEach(async () => {
  await real?.stop();
  real = null;
});

function serve(view: ForgeApprovalView) {
  real!.reads.set("forge.approvals:read", () => ({
    result: { command: "forge.approvals", result: { op: "approval", data: view } },
  }));
}

async function open(view: ForgeApprovalView) {
  real = await startData();
  serve(view);
  await renderScreen(real.data, ApprovalScreen as never, {
    machine: MACHINE,
    operation: "op-1",
    subject: JSON.stringify(SUBJECT),
  });
  await act(async () => {
    await settle();
  });
}

describe("approving a forge write on real AppData", () => {
  it("reads the operation before enabling Approve and shows its exact payload", async () => {
    await open(
      approvalView(
        { kind: "issue", mutation: { action: "comment", body: "Ship it" } },
        ISSUE,
        "low_impact",
      ),
    );
    expect(real!.sent()).toEqual(["forge.approvals:read"]);
    expect(screen.getByTestId("forgeApproval.title").props.children).toBe("Comment on issue #12");
    expect(screen.getByText("Ship it")).toBeTruthy();
    expect(screen.getByTestId("forgeApproval.approve")).toBeTruthy();
  });

  it("a destructive merge needs a separate confirmation; the decision carries the read digest", async () => {
    const view = approvalView(MERGE, REVIEW, "destructive");
    await open(view);
    real!.dispatches.push({
      result: {
        command: "forge.approvals",
        result: { op: "decision", data: { ...view.approval, state: "approved" } },
      },
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("forgeApproval.approve"));
      await settle();
    });
    // The first tap only opens the confirmation; nothing was sent.
    expect(real!.sent()).toEqual(["forge.approvals:read"]);
    expect(screen.getByTestId("forgeApproval.confirm")).toBeTruthy();
    serve(
      approvalView(MERGE, REVIEW, "destructive", { state: "consumed", operation: "acknowledged" }),
    );
    await act(async () => {
      fireEvent.press(screen.getByTestId("forgeApproval.confirmDestructive"));
      await settle();
    });
    expect(real!.sent()).toEqual([
      "forge.approvals:read",
      "forge.approvals:decide",
      "forge.approvals:read",
    ]);
    expect(JSON.stringify(real!.written())).toContain(
      `"destructive_confirmation":{"operation_id":"op-1","digest":"${"d".repeat(64)}"}`,
    );
    expect(screen.getByTestId("forgeApproval.title").props.children).toBe("Merged MR !15");
  });

  it("a CI cancel bound below destructive still asks for the confirmation", async () => {
    await open(
      approvalView(
        { kind: "ci", action: { action: "cancel_run", run: run() } },
        run().handle,
        "operation",
      ),
    );
    await act(async () => {
      fireEvent.press(screen.getByTestId("forgeApproval.approve"));
      await settle();
    });
    expect(screen.getByTestId("forgeApproval.confirm")).toBeTruthy();
    expect(real!.sent()).toEqual(["forge.approvals:read"]);
  });

  it("deny sends a deny bound to the shown operation and digest", async () => {
    const view = approvalView(MERGE, REVIEW, "destructive");
    await open(view);
    real!.dispatches.push({
      result: {
        command: "forge.approvals",
        result: { op: "decision", data: { ...view.approval, state: "denied" } },
      },
    });
    serve(approvalView(MERGE, REVIEW, "destructive", { state: "denied" }));
    await act(async () => {
      fireEvent.press(screen.getByTestId("forgeApproval.deny"));
      await settle();
    });
    expect(JSON.stringify(real!.written())).toContain(
      `"answer":{"operation_id":"op-1","digest":"${"d".repeat(64)}","decision":{"decision":"deny"}}`,
    );
    expect(screen.getByTestId("forgeApproval.title").props.children).toBe("Didn't merge MR !15");
    expect(screen.queryByTestId("forgeApproval.approve")).toBeNull();
  });

  it("an approval answered or revoked elsewhere is read-only", async () => {
    await open(approvalView(MERGE, REVIEW, "destructive", { state: "revoked" }));
    expect(screen.queryByTestId("forgeApproval.approve")).toBeNull();
    expect(screen.queryByTestId("forgeApproval.deny")).toBeNull();
  });

  it("an expired approval is read-only", async () => {
    await open(approvalView(MERGE, REVIEW, "destructive", { expires: Date.now() - 1 }));
    expect(screen.getByTestId("forgeApproval.stale")).toBeTruthy();
    expect(screen.queryByTestId("forgeApproval.approve")).toBeNull();
  });

  it("an owner-generation change refuses and shows why", async () => {
    real = await startData();
    real.reads.set("forge.approvals:read", () => ({
      error: { class: "conflict", code: "forge_approval_owner_changed", message: "changed" },
    }));
    await renderScreen(real.data, ApprovalScreen as never, {
      machine: MACHINE,
      operation: "op-1",
      subject: JSON.stringify(SUBJECT),
    });
    await act(async () => {
      await settle();
    });
    expect(screen.getByTestId("forgeApproval.stale")).toBeTruthy();
    expect(screen.queryByTestId("forgeApproval.approve")).toBeNull();
  });

  it("a stale digest refused by the server is shown, never resent", async () => {
    const view = approvalView(
      { kind: "issue", mutation: { action: "comment", body: "x" } },
      ISSUE,
      "low_impact",
    );
    await open(view);
    real!.dispatches.push({
      error: {
        class: "conflict",
        code: "forge_approval_digest",
        message: "The digest doesn't match.",
      },
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("forgeApproval.approve"));
      await settle();
    });
    expect(screen.getByTestId("forgeApproval.error")).toBeTruthy();
    expect(real!.sent().filter((name) => name === "forge.approvals:decide")).toHaveLength(1);
  });
});

describe("offline", () => {
  it("disables Decide and journals nothing while the machine is offline", async () => {
    real = await startData({ state: "offline" });
    const client = new TasksClient(real.data);
    const decide: UiCommand = {
      command: "forge.approvals",
      subject: SUBJECT,
      request: {
        op: "decide",
        answer: { operation_id: "op-1", digest: "d", decision: { decision: "deny" } },
      },
    };
    await expect(client.operate(MACHINE, decide as never)).rejects.toMatchObject({
      error: { code: "machine.offline" },
    });
    expect(real.double.calls.filter((call) => call.kind === "admit")).toEqual([]);
    await renderScreen(real.data, ApprovalScreen as never, {
      machine: MACHINE,
      operation: "op-1",
      subject: JSON.stringify(SUBJECT),
    });
    expect(screen.getByTestId("forgeApproval.loading")).toBeTruthy();
    expect(screen.queryByTestId("forgeApproval.approve")).toBeNull();
    expect(real.sent()).toEqual([]);
  });
});
