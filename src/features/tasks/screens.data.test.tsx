import type {
  ForgeBoardItem,
  TaskPublication,
  UiCommand,
  WatchState,
} from "@melonsmasher/noli-contracts";
import { act, screen, within } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { handle, job, REVIEW, run } from "./__fixtures__/forge";
import {
  attempt,
  attemptStatus,
  boardDefinition,
  boardItem,
  boardItems,
  boards,
  ci,
  CONTEXT,
  PROJECT,
  PROJECT_ID,
  progress,
  reviewDetail,
  reviewThreads,
  SHA,
  thread,
  watch,
} from "./__fixtures__/screens";
import { AttemptScreen } from "./screens/AttemptScreen";
import { BoardScreen } from "./screens/BoardScreen";
import { CiScreen } from "./screens/CiScreen";
import { ReviewScreen } from "./screens/ReviewScreen";
import { TasksScreen } from "./screens/TasksScreen";
import {
  answer,
  layOut,
  MACHINE,
  publishProject,
  pull,
  renderScreen,
  serveProject,
  settle,
  startData,
  type RealData,
} from "./testing/real-data";

// Native menus: render the trigger, keep the actions and the handler reachable.
jest.mock("@react-native-menu/menu", () => {
  const { View: MockView } = jest.requireActual("react-native");
  return {
    MenuView: ({
      children,
      testID,
      actions,
      onPressAction,
    }: {
      children: ReactNode;
      testID?: string;
      actions: unknown;
      onPressAction: unknown;
    }) => (
      <MockView testID={testID} {...{ actions, onPressAction }}>
        {children}
      </MockView>
    ),
  };
});

let real: RealData | null = null;
afterEach(async () => {
  await real?.stop();
  real = null;
});

/** Lets the chained reads (account, then the route's own) and their renders finish. */
async function idle() {
  await act(async () => {
    for (let round = 0; round < 6; round++) await settle();
  });
}

const count = (name: string) => real!.sent().filter((sent) => sent === name).length;

describe("Tasks lists are virtualised", () => {
  it("a CI run with 300 jobs mounts only the jobs in the list's window", async () => {
    real = await startData();
    serveProject(real, CONTEXT);
    const jobs = Array.from({ length: 300 }, (_, index) =>
      job({ name: `job-${index}`, status: "success", handle: handle("job", String(index)) }),
    );
    real.reads.set("forge.ci", () => answer("forge.ci", ci(jobs)));
    await renderScreen(real.data, CiScreen as never, {
      machine: MACHINE,
      project: PROJECT_ID,
      sha: SHA,
      ref: "main",
    });
    await publishProject(real, PROJECT);
    await idle();
    // Before native layout the list mounts no rows at all.
    expect(screen.queryAllByTestId(/^taskCi\.job\.job-\d+$/)).toHaveLength(0);

    await layOut("taskCi.screen");
    const mounted = screen.queryAllByTestId(/^taskCi\.job\.job-\d+$/);
    expect(mounted.length).toBeGreaterThan(3);
    expect(mounted.length).toBeLessThan(40);
    expect(screen.getByTestId("taskCi.job.job-0")).toBeTruthy();
    expect(screen.queryByTestId("taskCi.job.job-299")).toBeNull();
  });
});

describe("pull to refresh reads every section again", () => {
  it("an attempt's pull re-reads its progress, outcome and watches, and shows what changed", async () => {
    real = await startData();
    const history = attempt();
    let published: TaskPublication["status"] | null = null;
    let watchState: WatchState = "active";
    real.reads.set("tasks.attempt_status", () =>
      answer("tasks.attempt_status", attemptStatus(history)),
    );
    real.reads.set("forge", () => answer("forge", { op: "cache_context", result: CONTEXT }));
    real.reads.set("tasks.attempt_history", () =>
      answer("tasks.attempt_history", { attempts: [history], next: null }),
    );
    real.reads.set("task.progress", (command: UiCommand) => {
      const kind =
        command.command === "task.progress" && command.request.type === "status"
          ? command.request.kind
          : "progress";
      return answer(
        "task.progress",
        progress(history, kind, kind === "progress" ? published : null),
      );
    });
    real.reads.set("tasks.watches", () => answer("tasks.watches", [watch("w1", watchState)]));
    await renderScreen(real.data, AttemptScreen as never, {
      machine: MACHINE,
      project: PROJECT_ID,
      attempt: "a1",
    });
    await idle();
    await layOut("taskAttempt.screen", 3000);
    expect(count("task.progress")).toBe(2);
    expect(count("tasks.watches")).toBe(1);
    expect(
      within(screen.getByTestId("taskAttempt.progress.progress")).getByText("Nothing posted yet"),
    ).toBeTruthy();
    expect(within(screen.getByTestId("taskAttempt.watch.w1")).getByText("Watching")).toBeTruthy();

    // The upstream comment was posted and the watch finished while the screen stayed open.
    published = "published";
    watchState = "terminal";
    await pull("taskAttempt.screen");
    await idle();

    expect(count("tasks.attempt_status")).toBe(2);
    expect(count("task.progress")).toBe(4);
    expect(count("tasks.watches")).toBe(2);
    expect(
      within(screen.getByTestId("taskAttempt.progress.progress")).getByText("Posted"),
    ).toBeTruthy();
    expect(within(screen.getByTestId("taskAttempt.watch.w1")).getByText("Finished")).toBeTruthy();
  });

  it("a board's pull re-reads discovery, the definition and the shown list's items", async () => {
    real = await startData();
    serveProject(real, CONTEXT);
    const reads = { discover: 0, definition: 0, items: 0 };
    let lists = ["To do", "Doing"];
    let items: ForgeBoardItem[] = [boardItem("12", "Keep the pairing backoff")];
    real.reads.set("forge.boards", (command: UiCommand) => {
      const action = command.command === "forge.boards" ? command.request.read.action : "discover";
      if (action === "discover" || action === "definition" || action === "items") reads[action]++;
      return answer(
        "forge.boards",
        action === "definition"
          ? boardDefinition(lists)
          : action === "items"
            ? boardItems(items)
            : boards(),
      );
    });
    await renderScreen(real.data, BoardScreen as never, {
      machine: MACHINE,
      project: PROJECT_ID,
    });
    await publishProject(real, PROJECT);
    await idle();
    await layOut("taskBoard.screen", 3000);
    expect(reads).toEqual({ discover: 1, definition: 1, items: 1 });
    expect(screen.getByText("Keep the pairing backoff")).toBeTruthy();

    // Elsewhere, a list was added and another issue moved into the shown list.
    lists = ["To do", "Doing", "Review"];
    items = [...items, boardItem("13", "Show the retry in the radio")];
    await pull("taskBoard.screen");
    await idle();

    expect(reads).toEqual({ discover: 2, definition: 2, items: 2 });
    expect(screen.getByTestId("taskBoard.list.list-2")).toBeTruthy();
    expect(screen.getByText("Show the retry in the radio")).toBeTruthy();
  });
});

describe("review threads", () => {
  it("shows every comment in a thread before Reply and Resolve", async () => {
    real = await startData();
    serveProject(real, CONTEXT);
    real.reads.set("forge.reviews", (command: UiCommand) =>
      answer(
        "forge.reviews",
        command.command === "forge.reviews" && command.request.read.op === "threads"
          ? reviewThreads([
              thread("t1", [
                "Why keep the backoff on the session?",
                "It survives a reconnect there.",
                "Then the retry test needs a reconnect case.",
              ]),
            ])
          : reviewDetail(),
      ),
    );
    await renderScreen(real.data, ReviewScreen as never, {
      machine: MACHINE,
      project: PROJECT_ID,
      number: "15",
      handle: JSON.stringify(REVIEW),
    });
    await publishProject(real, PROJECT);
    await idle();
    await layOut("taskReview.screen", 4000);

    const shown = within(screen.getByTestId("taskReview.thread.0"));
    expect(shown.getByText("sam: Why keep the backoff on the session?")).toBeTruthy();
    expect(shown.getByText("reviewer: It survives a reconnect there.")).toBeTruthy();
    expect(shown.getByText("sam: Then the retry test needs a reconnect case.")).toBeTruthy();
    expect(shown.queryByText(/more repl/i)).toBeNull();
    expect(shown.getByText("Reply")).toBeTruthy();
    expect(shown.getByText("Resolve")).toBeTruthy();
  });
});

describe("review CI", () => {
  it("shows the jobs of a review's merge-request pipeline, whose ref and commit differ from the source", async () => {
    real = await startData();
    serveProject(real, CONTEXT);
    const merged = "e".repeat(40);
    const selections: unknown[] = [];
    real.reads.set("forge.ci", (command: UiCommand) => {
      const selection = command.command === "forge.ci" ? command.request.selection : null;
      selections.push(selection);
      // As the server's select_run: a requested commit or ref must be the run's own.
      if (selection?.sha || selection?.git_ref) {
        return {
          error: {
            class: "input",
            code: "forge_input",
            message: "Run does not match the selected exact commit/ref.",
          },
        };
      }
      const pipeline = run({
        sha: merged,
        git_ref: "refs/merge-requests/15/merge",
        event: "merge_request_event",
        status: "failed",
      });
      return answer(
        "forge.ci",
        ci(
          [
            job({ name: "lint", status: "success", handle: handle("job", "1") }),
            job({ name: "test", status: "failed", handle: handle("job", "2") }),
          ],
          pipeline,
        ),
      );
    });
    await renderScreen(real.data, CiScreen as never, {
      machine: MACHINE,
      project: PROJECT_ID,
      sha: SHA,
      ref: "noli/issue-12-a1",
      review: JSON.stringify(REVIEW),
    });
    await publishProject(real, PROJECT);
    await idle();
    await layOut("taskCi.screen", 3000);

    expect(selections).toEqual([
      { sha: null, git_ref: null, review: REVIEW, run: null, attempt: null },
    ]);
    expect(screen.queryByTestId("taskCi.error")).toBeNull();
    expect(screen.getByTestId("taskCi.job.lint")).toBeTruthy();
    expect(screen.getByTestId("taskCi.job.test")).toBeTruthy();
  });
});

describe("the issue list's state filter (T3 ListFilterMenu)", () => {
  it("is a chip menu after the search field, and choosing a state reads that state", async () => {
    real = await startData();
    serveProject(real, CONTEXT);
    const states: unknown[] = [];
    real.reads.set("forge.issues", (command: UiCommand) => {
      if (command.command === "forge.issues" && command.request.read.action === "list") {
        states.push((command.request.read.query as { state?: unknown }).state);
      }
      return { error: { class: "unavailable", code: "test.unserved", message: "Not served." } };
    });
    await renderScreen(real.data, TasksScreen as never, {
      machine: MACHINE,
      project: PROJECT_ID,
    });
    await publishProject(real, PROJECT);
    await idle();
    await layOut("tasks.screen");
    await idle();

    expect(screen.queryByTestId("tasks.search")).toBeTruthy();
    const chip = screen.getByTestId("tasks.state");
    expect(chip.props.accessibilityLabel).toBe("Issue state: Open");
    const menu = screen.getByTestId("tasks.stateMenu");
    expect(
      (menu.props.actions as { id: string; title: string; state?: string }[]).map((action) => [
        action.id,
        action.state,
      ]),
    ).toEqual([
      ["open", "on"],
      ["closed", "off"],
      ["all", "off"],
    ]);
    const before = states.length;
    const select = menu.props.onPressAction as (event: { nativeEvent: { event: string } }) => void;
    await act(async () => select({ nativeEvent: { event: "closed" } }));
    await idle();
    expect(screen.getByTestId("tasks.state").props.accessibilityLabel).toBe("Issue state: Closed");
    expect(states.slice(before)).toContain("closed");
  });
});
