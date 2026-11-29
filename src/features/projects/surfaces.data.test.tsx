import { act, screen } from "@testing-library/react-native";

import { STRESS_ICONS } from "../inbox/stress/icons";
import { NewThreadProjectScreen } from "../new-thread/NewThreadProjectScreen";
import { NOLI_MOBILE, NOLI_MOBILE_ID } from "../tasks/__fixtures__/session";
import { TaskProjectsScreen } from "../tasks/screens/TaskProjectsScreen";
import {
  answer,
  layOut,
  MACHINE,
  publishProject,
  renderScreen,
  settle,
  startData,
  type RealData,
} from "../tasks/testing/real-data";

// The project pickers show each project's icon from its machine,
// over the real data layer: `projects.icon` answered by
// the facade double, the image at the variant for the badge's size.

const ICON = STRESS_ICONS.p0!;
let real: RealData | null = null;
afterEach(async () => {
  await real?.stop();
  real = null;
});

/** Lets the icon cache's pass (a zero timeout) and its reads settle. */
async function idle() {
  for (let round = 0; round < 6; round++) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await settle();
    });
  }
}

async function open(screenComponent: unknown, params: Record<string, string>) {
  real = await startData();
  real.reads.set("projects.icon", (command) =>
    answer("projects.icon", command.command === "projects.icon" ? ICON : null),
  );
  await renderScreen(real.data, screenComponent as never, params);
  await publishProject(real, NOLI_MOBILE);
  await idle();
}

describe("project icons on the project pickers", () => {
  it("New thread: each project of the machine", async () => {
    await open(NewThreadProjectScreen, { machine: MACHINE });
    const image = await screen.findByTestId(`newThread.project.${NOLI_MOBILE_ID}.icon.image`);
    // 28 pt at the test renderer's pixel ratio.
    expect(image.props.source.uri.startsWith("data:image/png;base64,")).toBe(true);
    expect(real!.sent()).toContain("projects.icon");
  });

  it("Settings → Tasks: each project on every machine", async () => {
    await open(TaskProjectsScreen, {});
    await layOut("taskProjects.screen");
    expect(
      await screen.findByTestId(`taskProjects.project.${NOLI_MOBILE_ID}.icon.image`),
    ).toBeOnTheScreen();
  });
});
