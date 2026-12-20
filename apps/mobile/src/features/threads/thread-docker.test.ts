import type { ThreadStructureVisibleTurnItem } from "@noli/client-runtime/state/models";
import { dockerLaneId, EnvironmentId, ProjectId, ThreadId, type DockerLane } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  threadDockerContainers,
  threadDockerLane,
  threadDockerResourcesQuery,
  threadDockerSignals,
  threadHasDocker,
  watchesThreadDocker,
} from "./thread-docker";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const projectId = ProjectId.make("project");

describe("when the thread's Docker stream opens", () => {
  it("never opens on a machine without Docker, off screen, or in the background", () => {
    const query = (gate: { servesDocker: boolean; focused: boolean; active: boolean }) =>
      threadDockerResourcesQuery({
        environmentId,
        threadId,
        projectId,
        watch: watchesThreadDocker(gate),
      });
    expect(query({ servesDocker: false, focused: true, active: true })).toBeNull();
    expect(query({ servesDocker: true, focused: false, active: true })).toBeNull();
    expect(query({ servesDocker: true, focused: true, active: false })).toBeNull();
    expect(query({ servesDocker: true, focused: true, active: true })).toEqual({
      environmentId,
      input: { scope: { kind: "thread", threadId } },
    });
  });

  it("waits for the thread's project", () => {
    expect(
      threadDockerResourcesQuery({ environmentId, threadId, projectId: null, watch: true }),
    ).toBeNull();
  });
});

const lane = (rows: ReadonlyArray<{ name: string; state: string }>) =>
  ({
    id: dockerLaneId({ kind: "thread", threadId, projectId }),
    rows: rows.map((row) => ({ kind: "container", id: row.name, ...row })),
    counts: { containers: rows.length, running: 0, images: 0, volumes: 0, networks: 0 },
    moreRows: 0,
  }) as unknown as DockerLane;

describe("the thread's Docker lane", () => {
  it("is the thread's own lane, with running containers first", () => {
    const own = lane([
      { name: "db", state: "exited" },
      { name: "web", state: "running" },
    ]);
    const other = { ...own, id: "thread:other" } as unknown as DockerLane;
    expect(threadDockerLane({ lanes: [other, own] }, threadId, projectId)).toBe(own);
    expect(threadDockerLane(null, threadId, projectId)).toBeNull();
    expect(threadDockerContainers(own).map((row) => row.name)).toEqual(["web", "db"]);
  });
});

describe("the thread's Docker signals", () => {
  const item = (fields: Record<string, unknown>) =>
    ({ item: fields }) as unknown as ThreadStructureVisibleTurnItem;

  it("counts waiting requests and keeps the two latest refusals", () => {
    const items = [
      item({ type: "system_notice", id: "turn-item:docker-notice:1", runId: "r1", message: "a" }),
      item({ type: "system_notice", id: "turn-item:docker-notice:2", runId: "r2", message: "b" }),
      item({ type: "system_notice", id: "turn-item:docker-notice:3", runId: "r2", message: "c" }),
      item({ type: "approval_request", docker: {}, status: "waiting" }),
      item({ type: "system_notice", id: "other", runId: "r2", message: "not docker" }),
    ];
    const signals = threadDockerSignals(items);
    expect(signals.waiting).toBe(1);
    expect(signals.notices.map((notice) => notice.message)).toEqual(["c", "b"]);
  });

  it("shows for a lane's containers, a waiting request, or a refusal in the latest run only", () => {
    const quiet = { waiting: 0, notices: [] };
    const refused = { waiting: 0, notices: [{ id: "n", runId: "old", message: "no" }] };
    expect(threadHasDocker({ lane: null, signals: quiet, latestRunId: "r" })).toBe(false);
    // A lane of volumes alone has nothing the phone lists.
    expect(threadHasDocker({ lane: lane([]), signals: quiet, latestRunId: "r" })).toBe(false);
    expect(
      threadHasDocker({
        lane: lane([{ name: "db", state: "exited" }]),
        signals: quiet,
        latestRunId: "r",
      }),
    ).toBe(true);
    expect(
      threadHasDocker({ lane: null, signals: { ...quiet, waiting: 1 }, latestRunId: "r" }),
    ).toBe(true);
    expect(threadHasDocker({ lane: null, signals: refused, latestRunId: "r" })).toBe(false);
    expect(threadHasDocker({ lane: null, signals: refused, latestRunId: "old" })).toBe(true);
  });
});
