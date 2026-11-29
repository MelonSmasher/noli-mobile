import type { UiCommand } from "@melonsmasher/noli-contracts";

import { MACHINE, settle, startData, type RealData } from "../new-thread/testing/real-data";
import { STRESS_ICONS } from "../inbox/stress/icons";
import { ManualIconClock } from "./__fixtures__/icon-cache";
import { ProjectIconCache } from "./icon-cache";
import type { IconCheckout } from "./model/icons";
import { appDataIconSource } from "./ProjectIcon";

const ICON = STRESS_ICONS.p0!;
const NOLI: IconCheckout = {
  machineId: MACHINE,
  projectId: "p1",
  path: "/src/noli",
  repositoryKey: "git:noli",
  cloning: false,
};

let h: RealData | null = null;
let cache: ProjectIconCache | null = null;
afterEach(async () => {
  cache?.dispose();
  await h?.stop();
  h = null;
});

async function show(data: RealData) {
  const clock = new ManualIconClock();
  cache = new ProjectIconCache(appDataIconSource(data.data), clock);
  cache.subscribe(NOLI, () => undefined);
  for (let round = 0; round < 6; round++) {
    clock.advance(0);
    await settle();
  }
  return cache;
}

describe("project icons over the real data layer", () => {
  it("reads projects.icon from the project's machine and shows it again after a restart offline", async () => {
    h = await startData();
    const asked: UiCommand[] = [];
    h.reads.set("projects.icon", (command) => {
      asked.push(command);
      return { result: { command: "projects.icon", result: ICON } };
    });
    expect((await show(h)).get(NOLI)).toEqual(ICON);
    expect(asked).toEqual([{ command: "projects.icon", project_id: "p1" }]);
    // Read-only: the phone never writes a machine's icon cache.
    expect(h.admitted()).toEqual([]);
    cache!.dispose();
    cache = null;
    await h.stop();

    // A cold start where the machine doesn't answer: the stored icon shows.
    const storage = h.storage;
    h = await startData(storage);
    h.reads.set("projects.icon", () => ({ lost: true }));
    expect((await show(h)).get(NOLI)).toEqual(ICON);
  });

  it("goes with Clear cache", async () => {
    h = await startData();
    h.reads.set("projects.icon", () => ({ result: { command: "projects.icon", result: ICON } }));
    await show(h);
    expect(
      (await h.data.projectIcons.load(MACHINE, [NOLI.projectId])).get(NOLI.projectId)?.asset,
    ).toEqual(ICON);
    cache!.dispose();
    await h.data.clearCache({ drafts: "keep" });
    expect(await h.data.projectIcons.load(MACHINE, [NOLI.projectId])).toEqual(new Map());
  });
});
