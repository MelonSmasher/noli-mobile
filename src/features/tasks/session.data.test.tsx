import type { ForgeAccountState } from "@melonsmasher/noli-contracts";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { boards } from "./__fixtures__/screens";
import { cacheContext, NOLI_MOBILE, NOLI_MOBILE_ID, serverInfo } from "./__fixtures__/session";
import { BoardScreen } from "./screens/BoardScreen";
import {
  answer,
  MACHINE,
  publishProject,
  publishServerInfo,
  renderScreen,
  settle,
  startData,
  type Answer,
  type RealData,
} from "./testing/real-data";

// Regression: Tasks from a thread bound to a self-hosted GitLab project said
// "Forge account needed — The machine answered for another repository".

let real: RealData | null = null;
afterEach(async () => {
  await real?.stop();
  real = null;
});

const GATE = "taskBoard.screen";

async function idle() {
  await act(async () => {
    for (let round = 0; round < 6; round++) await settle();
  });
}

/** Opens the project's board with the machine answering `forge cache_context` with `context`. */
async function open(
  context: () => Answer,
  account: { state?: ForgeAccountState; generation?: number } = {},
) {
  real = await startData();
  real.reads.set("forge", context);
  real.reads.set("forge.boards", () => answer("forge.boards", boards()));
  await renderScreen(real.data, BoardScreen as never, {
    machine: MACHINE,
    project: NOLI_MOBILE_ID,
  });
  await publishProject(real, NOLI_MOBILE);
  await publishServerInfo(real, serverInfo(account.state, account.generation));
  await idle();
}

const contextAnswer =
  (projectId = "39", generation = 3) =>
  () =>
    answer("forge", { op: "cache_context", result: cacheContext(projectId, generation) });

const shown = (state: string) => screen.queryByTestId(`${GATE}.${state}`);

it("opens a bound project's tasks when the machine's answer arrives with the facade's key order", async () => {
  await open(contextAnswer());
  for (const state of ["mismatch", "account", "unchecked", "checking"]) {
    expect(shown(state)).toBeNull();
  }
  expect(real!.sent()).toContain("forge.boards");
});

it("reports an answer for another repository as a mismatch, and Try again asks again", async () => {
  let projectId = "40";
  await open(() => contextAnswer(projectId)());
  expect(shown("mismatch")).toBeTruthy();
  expect(screen.getByText("The answer was for another repository")).toBeTruthy();
  expect(screen.queryByText("Forge account needed")).toBeNull();
  expect(real!.sent().filter((name) => name === "forge")).toHaveLength(1);

  projectId = "39";
  await act(async () => {
    fireEvent.press(screen.getByTestId(`${GATE}.mismatch.retry`));
  });
  await idle();
  expect(real!.sent().filter((name) => name === "forge")).toHaveLength(2);
  expect(shown("mismatch")).toBeNull();
  expect(real!.sent()).toContain("forge.boards");
});

describe("'Forge account needed' only when the server says so", () => {
  it("no acting account bound (forge_actor_missing)", async () => {
    await open(() => ({
      error: {
        class: "input",
        code: "forge_actor_missing",
        message: "Select an acting account for this repository in Forge settings.",
      },
    }));
    expect(shown("account")).toBeTruthy();
    expect(screen.getByText("Forge account needed")).toBeTruthy();
  });

  it("the server lists the account as needing sign-in", async () => {
    await open(contextAnswer(), { state: "needs_sign_in" });
    expect(shown("account")).toBeTruthy();
    expect(screen.getByText("Sign sam in again in Noli on desktop.")).toBeTruthy();
  });

  it("any other failure says the account couldn't be checked, with Try again", async () => {
    await open(() => ({
      error: { class: "unavailable", code: "forge_unavailable", message: "GitLab timed out." },
    }));
    expect(shown("unchecked")).toBeTruthy();
    expect(screen.getByText("Couldn't check the forge account")).toBeTruthy();
    expect(screen.queryByText("Forge account needed")).toBeNull();
    expect(screen.getByTestId(`${GATE}.unchecked.retry`)).toBeTruthy();
  });

  it("an account that changed since the answer isn't called missing", async () => {
    await open(contextAnswer("39", 2));
    expect(shown("unchecked")).toBeTruthy();
    expect(screen.queryByText("Forge account needed")).toBeNull();
  });
});
