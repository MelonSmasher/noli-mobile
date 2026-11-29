import type { Project } from "@melonsmasher/noli-contracts";
import type { Appearance } from "@melonsmasher/noli-presentation/themes";
import { act, screen } from "@testing-library/react-native";

import { routeSubtree, setDevice, stable } from "../../__render__/render-checks";
import {
  ThreadMenuProbe,
  GITHUB_PROJECT,
  GITLAB_PROJECT,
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

const CASES: Readonly<Record<string, Project>> = {
  GitLab: GITLAB_PROJECT,
  GitHub: GITHUB_PROJECT,
  "no recognised forge": UNKNOWN_FORGE_PROJECT,
};

let real: RealData | null = null;
beforeEach(() => setDevice());
afterEach(async () => {
  await real?.stop();
  real = null;
});

describe.each(["light", "dark"] as Appearance[])(
  "thread menu's Tasks entry, Evergruv %s",
  (appearance) => {
    it.each(Object.keys(CASES))("%s", async (name) => {
      const project = CASES[name]!;
      real = await startData();
      await renderScreen(
        real.data,
        ThreadMenuProbe as never,
        { machine: MACHINE, project: project.id },
        appearance,
      );
      await publishProject(real, project);
      await act(async () => {
        await settle();
      });
      expect(stable(routeSubtree(screen.toJSON(), "probe.menu"))).toMatchSnapshot();
    });
  },
);
