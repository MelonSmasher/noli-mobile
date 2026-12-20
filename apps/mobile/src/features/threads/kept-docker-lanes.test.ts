import { dockerLaneId, EnvironmentId, ProjectId, ThreadId, type DockerLane } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  clearKeptDockerLanesEnvironment,
  keptDockerLaneKey,
  keptDockerLanesAtom,
  withKeptDockerLane,
} from "./kept-docker-lanes";

const threadId = ThreadId.make("thread");
const lane = {
  id: dockerLaneId({ kind: "thread", threadId, projectId: ProjectId.make("project") }),
  rows: [],
  counts: { containers: 0, running: 0, images: 0, volumes: 0, networks: 0 },
  moreRows: 0,
} as unknown as DockerLane;

describe("kept Docker lanes", () => {
  it("records a thread's lane, keeps the same map for no change, and drops a lane gone", () => {
    const key = keptDockerLaneKey(EnvironmentId.make("env"), threadId);
    const kept = withKeptDockerLane(new Map(), key, lane);
    expect(kept.get(key)).toBe(lane);
    expect(withKeptDockerLane(kept, key, lane)).toBe(kept);
    expect(withKeptDockerLane(kept, key, null).has(key)).toBe(false);
  });

  it("forgets only the forgotten machine's lanes, even one whose id starts the same", () => {
    const forgotten = keptDockerLaneKey(EnvironmentId.make("env"), threadId);
    const other = keptDockerLaneKey(EnvironmentId.make("env-2"), threadId);
    appAtomRegistry.set(
      keptDockerLanesAtom,
      new Map([
        [forgotten, lane],
        [other, lane],
      ]),
    );
    clearKeptDockerLanesEnvironment("env");
    expect([...appAtomRegistry.get(keptDockerLanesAtom).keys()]).toEqual([other]);
  });
});
