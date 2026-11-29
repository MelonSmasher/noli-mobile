import type { Project } from "@melonsmasher/noli-contracts";
import { act, fireEvent, screen } from "@testing-library/react-native";

import {
  GITHUB_PROJECT,
  GITLAB_PROJECT,
  ThreadMenuProbe,
  UNKNOWN_FORGE_PROJECT,
} from "./__fixtures__/thread-menu";
import {
  MACHINE,
  publishProject,
  renderScreen,
  settle,
  startData,
  type RealData,
} from "./testing/real-data";

// The thread menu's Tasks entry shows the project's forge
// mark and names the provider, as desktop's dock does.

interface Action {
  readonly id: string;
  readonly title: string;
  readonly image?: string;
}

function tasksAction(): Action | undefined {
  const menu = screen.getByTestId("thread.more");
  return (menu.props.actions as Action[]).find((action) => action.id === "tasks");
}

let real: RealData | null = null;
afterEach(async () => {
  await real?.stop();
  real = null;
});

async function open(project: Project, features?: readonly string[]) {
  real = await startData(features ? { features } : {});
  await renderScreen(real.data, ThreadMenuProbe as never, {
    machine: MACHINE,
    project: project.id,
  });
  if (tasksAction()) await publishProject(real, project);
  await act(async () => {
    await settle();
  });
}

it.each([
  ["GitLab", GITLAB_PROJECT, "gitlab"],
  ["GitHub", GITHUB_PROJECT, "github"],
] as const)("a %s project shows the %s mark and names it", async (provider, project, mark) => {
  await open(project);
  expect(tasksAction()).toMatchObject({
    title: `Tasks on ${provider}`,
    image: `noli_menu_${mark}`,
  });
});

it("a project without a recognised forge falls back to the Tasks glyph, as desktop does", async () => {
  await open(UNKNOWN_FORGE_PROJECT);
  expect(tasksAction()).toMatchObject({ title: "Tasks", image: "noli_menu_tasks" });
});

it("opens the project's Tasks", async () => {
  await open(GITLAB_PROJECT);
  await act(async () => {
    fireEvent(screen.getByTestId("thread.more"), "pressAction", {
      nativeEvent: { event: "tasks" },
    });
    await settle();
  });
  expect(screen.getByTestId("probe.tasks")).toBeTruthy();
});

it("is hidden on a server without Tasks", async () => {
  await open(GITLAB_PROJECT, []);
  expect(screen.getByTestId("thread.more")).toBeTruthy();
  expect(tasksAction()).toBeUndefined();
});
