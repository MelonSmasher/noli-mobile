import type { UiCommand } from "@melonsmasher/noli-contracts";
import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { act, fireEvent, screen } from "@testing-library/react-native";
import type { ComponentType } from "react";

import { contrastFailures, routeSubtree, setDevice, stable } from "../../__render__/render-checks";
import { BUNDLED_THEME, mobileColorsFor, variantFor } from "../../ui/theme";
import { approvalView, handle, ISSUE, REVIEW, run, SUBJECT } from "./__fixtures__/forge";
import {
  attempt,
  attemptStatus,
  boardDefinition,
  boardItem,
  boardItems,
  boards,
  ci,
  comment,
  CONTEXT,
  issueDetail,
  issueTimeline,
  PROJECT,
  PROJECT_ID,
  progress,
  SHA,
  watch,
} from "./__fixtures__/screens";
import { ApprovalScreen } from "./screens/ApprovalScreen";
import { AttemptScreen } from "./screens/AttemptScreen";
import { BoardScreen } from "./screens/BoardScreen";
import { CiScreen } from "./screens/CiScreen";
import { IssueScreen } from "./screens/IssueScreen";
import {
  answer,
  layOut,
  MACHINE,
  publishProject,
  renderScreen,
  serveProject,
  settle,
  startData,
  type RealData,
} from "./testing/real-data";

const CASES = {
  "comment waiting for approval": approvalView(
    { kind: "issue", mutation: { action: "comment", body: "Fixed in !15." } },
    ISSUE,
    "low_impact",
  ),
  "merge waiting for approval": approvalView(
    {
      kind: "merge",
      action: { head_sha: "a".repeat(40), target_ref: "main", method: "squash", mode: "merge" },
    },
    REVIEW,
    "destructive",
  ),
  "pipeline cancel uncertain": approvalView(
    { kind: "ci", action: { action: "cancel_run", run: run() } },
    run().handle,
    "destructive",
    {
      state: "consumed",
      operation: "unknown",
    },
  ),
} as const;

let real: RealData | null = null;
beforeEach(() => {
  jest.useFakeTimers({
    now: 1_800_000_000_000,
    doNotFake: ["nextTick", "setImmediate", "queueMicrotask"],
  });
  setDevice();
});
afterEach(async () => {
  jest.useRealTimers();
  await real?.stop();
  real = null;
});

function expectBaseline(testID: string, appearance: Appearance) {
  const tree = routeSubtree(screen.toJSON(), testID);
  expect(
    contrastFailures(tree, mobileColorsFor(variantFor(BUNDLED_THEME, appearance)).screen),
  ).toEqual([]);
  expect(stable(tree)).toMatchSnapshot();
}

describe.each(["light", "dark"] as Appearance[])("forge approval, Evergruv %s", (appearance) => {
  it.each(Object.keys(CASES))("%s", async (name) => {
    real = await startData();
    const view = CASES[name as keyof typeof CASES];
    real.reads.set("forge.approvals:read", () => ({
      result: { command: "forge.approvals", result: { op: "approval", data: view } },
    }));
    await renderScreen(
      real.data,
      ApprovalScreen as never,
      { machine: MACHINE, operation: "op-1", subject: JSON.stringify(SUBJECT) },
      appearance,
    );
    await act(async () => {
      await settle();
    });
    if (name === "merge waiting for approval") {
      await act(async () => {
        fireEvent.press(screen.getByTestId("forgeApproval.approve"));
        await settle();
      });
    }
    expectBaseline("forgeApproval.screen", appearance);
  });
});

/** A populated route: what its reads answer, its params, and whether it opens a project. */
interface Populated {
  readonly screen: ComponentType<never>;
  readonly testID: string;
  readonly params: Record<string, string>;
  readonly project: boolean;
  serve(real: RealData): void;
}

const history = attempt();

const POPULATED: Readonly<Record<string, Populated>> = {
  issue: {
    screen: IssueScreen as never,
    testID: "taskIssue.screen",
    params: { machine: MACHINE, project: PROJECT_ID, number: "12", handle: JSON.stringify(ISSUE) },
    project: true,
    serve: (data) => {
      data.reads.set("forge.issues", (command: UiCommand) =>
        answer(
          "forge.issues",
          command.command === "forge.issues" && command.request.read.action === "timeline"
            ? issueTimeline([
                comment("n1", "Reproduced on the iPad after a Wi-Fi switch."),
                comment("n2", "The backoff resets because the session is rebuilt."),
              ])
            : issueDetail(),
        ),
      );
      data.reads.set("tasks.attempt_history", () =>
        answer("tasks.attempt_history", {
          attempts: [history, attempt({ id: "a0", state: "stopped", thread: false })],
          next: null,
        }),
      );
      data.reads.set("projects.branches", () =>
        answer("projects.branches", {
          project_id: PROJECT_ID,
          current: "refs/heads/main",
          branches: [
            { name: "origin/main", reference: "refs/remotes/origin/main", remote: true },
            { name: "main", reference: "refs/heads/main", remote: false },
          ],
        }),
      );
      data.reads.set("settings.get", () => answer("settings.get", {}));
    },
  },
  attempt: {
    screen: AttemptScreen as never,
    testID: "taskAttempt.screen",
    params: { machine: MACHINE, project: PROJECT_ID, attempt: "a1" },
    project: false,
    serve: (data) => {
      data.reads.set("tasks.attempt_status", () =>
        answer("tasks.attempt_status", attemptStatus(history)),
      );
      data.reads.set("forge", () => answer("forge", { op: "cache_context", result: CONTEXT }));
      data.reads.set("tasks.attempt_history", () =>
        answer("tasks.attempt_history", { attempts: [history], next: null }),
      );
      data.reads.set("task.progress", (command: UiCommand) =>
        answer(
          "task.progress",
          command.command === "task.progress" &&
            command.request.type === "status" &&
            command.request.kind === "progress"
            ? progress(history, "progress", "published")
            : progress(history, "outcome", null),
        ),
      );
      data.reads.set("tasks.watches", () =>
        answer("tasks.watches", [
          watch("w1", "active"),
          { ...watch("w2", "paused"), target: { kind: "ci", handle: REVIEW } },
        ]),
      );
    },
  },
  board: {
    screen: BoardScreen as never,
    testID: "taskBoard.screen",
    params: { machine: MACHINE, project: PROJECT_ID },
    project: true,
    serve: (data) => {
      data.reads.set("forge.boards", (command: UiCommand) => {
        const action = command.command === "forge.boards" ? command.request.read.action : null;
        return answer(
          "forge.boards",
          action === "definition"
            ? boardDefinition()
            : action === "items"
              ? boardItems([
                  boardItem("12", "Keep the pairing backoff across reconnects"),
                  boardItem("13", "Show the retry in the radio"),
                  boardItem("14", "Explain a refused pairing"),
                ])
              : boards(),
        );
      });
    },
  },
  CI: {
    screen: CiScreen as never,
    testID: "taskCi.screen",
    params: { machine: MACHINE, project: PROJECT_ID, sha: SHA, ref: "main" },
    project: true,
    serve: (data) => {
      data.reads.set("forge.ci", () =>
        answer(
          "forge.ci",
          ci(undefined, run({ sha: SHA, status: "failed", handle: handle("pipeline", "88") })),
        ),
      );
    },
  },
};

describe.each(["light", "dark"] as Appearance[])("populated Tasks, Evergruv %s", (appearance) => {
  it.each(Object.keys(POPULATED))("%s", async (name) => {
    const route = POPULATED[name]!;
    real = await startData();
    if (route.project) serveProject(real, CONTEXT);
    route.serve(real);
    await renderScreen(real.data, route.screen, route.params, appearance);
    if (route.project) await publishProject(real, PROJECT);
    await act(async () => {
      for (let round = 0; round < 6; round++) await settle();
    });
    await layOut(route.testID);
    expectBaseline(route.testID, appearance);
  });
});
