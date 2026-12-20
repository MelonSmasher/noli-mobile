import { dockerLaneId, EnvironmentId, ProjectId, ThreadId, type DockerLane } from "@noli/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  clearKeptDockerLanesEnvironment,
  keptDockerLane,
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
const env = EnvironmentId.make("env");

describe("kept Docker lanes", () => {
  afterEach(() => appAtomRegistry.set(keptDockerLanesAtom, new Map()));

  it("records a thread's lane, keeps the same map for no change, and drops a lane gone", () => {
    const kept = withKeptDockerLane(new Map(), env, threadId, lane);
    expect(keptDockerLane(kept, env, threadId)).toBe(lane);
    expect(withKeptDockerLane(kept, env, threadId, lane)).toBe(kept);
    const dropped = withKeptDockerLane(kept, env, threadId, null);
    expect(keptDockerLane(dropped, env, threadId)).toBeNull();
    expect(dropped.has(env)).toBe(false);
  });

  it("keeps machines apart, whatever their ids contain", () => {
    // Ids that a joined key would confuse: ("a", "b\0c") and ("a\0b", "c").
    const kept = withKeptDockerLane(
      new Map(),
      EnvironmentId.make("a"),
      ThreadId.make("b\u0000c"),
      lane,
    );
    expect(keptDockerLane(kept, EnvironmentId.make("a\u0000b"), ThreadId.make("c"))).toBeNull();
  });

  it("forgets only the forgotten machine's lanes, even one whose id starts the same", () => {
    const other = EnvironmentId.make("env-2");
    appAtomRegistry.set(
      keptDockerLanesAtom,
      withKeptDockerLane(withKeptDockerLane(new Map(), env, threadId, lane), other, threadId, lane),
    );
    clearKeptDockerLanesEnvironment("env");
    expect([...appAtomRegistry.get(keptDockerLanesAtom).keys()]).toEqual([other]);
  });
});
