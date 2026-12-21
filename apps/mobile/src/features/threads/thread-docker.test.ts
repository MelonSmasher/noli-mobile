import type { ThreadStructureVisibleTurnItem } from "@noli/client-runtime/state/models";
import { dockerLaneId, EnvironmentId, ProjectId, ThreadId, type DockerLane } from "@noli/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  clearKeptDockerLanesEnvironment,
  keptDockerLane,
  keptDockerLanesAtom,
  withKeptDockerLane,
} from "./kept-docker-lanes";

import {
  backgroundWorkSheetCovers,
  shownDockerLane,
  threadDockerContainers,
  threadDockerLane,
  dockerAccessReadsAgain,
  dockerRevokeInput,
  type DockerRevokeFlow,
  type DockerRevokeOutcome,
  type DockerRevokeStops,
  sameDockerRevokeStops,
  startDockerRevoke,
  threadDockerResourcesQuery,
  threadDockerSignals,
  threadHasDocker,
  watchesThreadDocker,
  type ThreadDockerSignals,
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
        capabilities: undefined,
      });
    expect(query({ servesDocker: false, focused: true, active: true })).toBeNull();
    expect(query({ servesDocker: true, focused: false, active: true })).toBeNull();
    expect(query({ servesDocker: true, focused: true, active: false })).toBeNull();
    expect(query({ servesDocker: true, focused: true, active: true })).toEqual({
      environmentId,
      input: { scope: { kind: "thread", threadId } },
    });
  });

  it("keeps the thread screen's line watching under its own Background work sheet only", () => {
    const stack = (top: { name: string; params?: object }) => ({
      index: 1,
      routes: [{ name: "Thread", params: { environmentId, threadId } }, top],
    });
    const sheet = { name: "ThreadBackgroundWork", params: { environmentId, threadId } };
    expect(backgroundWorkSheetCovers(stack(sheet), environmentId, threadId)).toBe(true);
    expect(
      backgroundWorkSheetCovers(
        stack({ ...sheet, params: { environmentId, threadId: "other" } }),
        environmentId,
        threadId,
      ),
    ).toBe(false);
    expect(
      backgroundWorkSheetCovers(stack({ ...sheet, name: "ThreadAgents" }), environmentId, threadId),
    ).toBe(false);
  });

  it("asks for the digest of the thread's access only from a machine that sends one", () => {
    const query = (capabilities: { dockerAccessDigest?: boolean } | undefined) =>
      threadDockerResourcesQuery({
        environmentId,
        threadId,
        projectId,
        watch: true,
        capabilities: capabilities as never,
      });
    expect(query({ dockerAccessDigest: true })?.input).toEqual({
      scope: { kind: "thread", threadId },
      access: true,
    });
    expect(query({ dockerAccessDigest: false })?.input).toEqual({
      scope: { kind: "thread", threadId },
    });
    expect(query(undefined)?.input).toEqual({ scope: { kind: "thread", threadId } });
  });

  it("waits for the thread's project", () => {
    expect(
      threadDockerResourcesQuery({
        environmentId,
        threadId,
        projectId: null,
        watch: true,
        capabilities: undefined,
      }),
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

  it("shows the last lane seen until the stream answers again, then the stream's", () => {
    const kept = lane([{ name: "web", state: "running" }]);
    // Not watched, or watched again but not answered yet: the last lane stands in.
    expect(shownDockerLane({ live: null, failed: false, kept, threadId, projectId })).toEqual({
      lane: kept,
      fresh: false,
    });
    // The stream answered: its lane, which is kept next; a lane gone since is gone.
    const now = lane([{ name: "web", state: "exited" }]);
    expect(
      shownDockerLane({ live: { lanes: [now] }, failed: false, kept, threadId, projectId }),
    ).toEqual({
      lane: now,
      fresh: true,
    });
    expect(
      shownDockerLane({ live: { lanes: [] }, failed: false, kept, threadId, projectId }),
    ).toEqual({
      lane: null,
      fresh: true,
    });
    // Only another thread's lane: this one has none now.
    const other = { ...now, id: "thread:other" } as unknown as DockerLane;
    expect(
      shownDockerLane({ live: { lanes: [other] }, failed: false, kept, threadId, projectId }),
    ).toEqual({ lane: null, fresh: true });
    // Failed while reconnecting, with an earlier answer still held: that answer's lane.
    expect(
      shownDockerLane({ live: { lanes: [now] }, failed: true, kept, threadId, projectId }),
    ).toEqual({ lane: now, fresh: true });
    // The stream failed with nothing to show: no lane, rather than a stale one with no end, and
    // the kept one is left for another view whose stream answers.
    expect(shownDockerLane({ live: null, failed: true, kept, threadId, projectId })).toEqual({
      lane: null,
      fresh: false,
    });
    // Before the thread's shell loads, nothing, and nothing kept is touched.
    for (const live of [null, { lanes: [now] }]) {
      expect(shownDockerLane({ live, failed: false, kept, threadId, projectId: null })).toEqual({
        lane: null,
        fresh: false,
      });
    }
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
    const has = (containers: number, signals: ThreadDockerSignals, latestRunId: string) =>
      threadHasDocker({ containers, signals, latestRunId });
    // A lane of volumes alone has nothing the phone lists.
    expect(has(0, quiet, "r")).toBe(false);
    expect(has(1, quiet, "r")).toBe(true);
    expect(has(0, { ...quiet, waiting: 1 }, "r")).toBe(true);
    expect(has(0, refused, "r")).toBe(false);
    expect(has(0, refused, "old")).toBe(true);
  });

  it("shows a thread that holds access to resources of yours, so each has its Revoke", () => {
    const quiet = { waiting: 0, notices: [] };
    expect(threadHasDocker({ containers: 0, shared: 1, signals: quiet, latestRunId: null })).toBe(
      true,
    );
    expect(threadHasDocker({ containers: 0, shared: 0, signals: quiet, latestRunId: null })).toBe(
      false,
    );
  });
});

describe("kept Docker lanes", () => {
  const keptEnv = environmentId;
  const keptLane = lane([{ name: "web", state: "running" }]);
  afterEach(() => appAtomRegistry.set(keptDockerLanesAtom, new Map()));

  it("records a thread's keptLane, keeps the same map for no change, and drops a keptLane gone", () => {
    const kept = withKeptDockerLane(new Map(), keptEnv, threadId, keptLane);
    expect(keptDockerLane(kept, keptEnv, threadId)).toBe(keptLane);
    expect(withKeptDockerLane(kept, keptEnv, threadId, keptLane)).toBe(kept);
    const dropped = withKeptDockerLane(kept, keptEnv, threadId, null);
    expect(keptDockerLane(dropped, keptEnv, threadId)).toBeNull();
    expect(dropped.has(keptEnv)).toBe(false);
  });

  it("keeps machines apart, whatever their ids contain", () => {
    // Ids that a joined key would confuse: ("a", "b\0c") and ("a\0b", "c").
    const kept = withKeptDockerLane(
      new Map(),
      EnvironmentId.make("a"),
      ThreadId.make("b\u0000c"),
      keptLane,
    );
    expect(keptDockerLane(kept, EnvironmentId.make("a\u0000b"), ThreadId.make("c"))).toBeNull();
  });

  it("forgets only the forgotten machine's lanes, even one whose id starts the same", () => {
    const other = EnvironmentId.make("env-2");
    appAtomRegistry.set(
      keptDockerLanesAtom,
      withKeptDockerLane(
        withKeptDockerLane(new Map(), keptEnv, threadId, keptLane),
        other,
        threadId,
        keptLane,
      ),
    );
    clearKeptDockerLanesEnvironment(keptEnv);
    expect([...appAtomRegistry.get(keptDockerLanesAtom).keys()]).toEqual([other]);
  });
});

describe("Revoke", () => {
  it("names the resources it ends access to, or none for everything the thread holds", () => {
    expect(dockerRevokeInput(threadId, null)).toEqual({ threadId });
    expect(
      dockerRevokeInput(threadId, [
        { kind: "volume", id: "v1", name: "data" } as never,
        { kind: "container", id: "c1" },
      ]),
    ).toEqual({
      threadId,
      resources: [
        { kind: "volume", id: "v1" },
        { kind: "container", id: "c1" },
      ],
    });
  });

  it("confirms again only when the containers it would stop changed, in any order", () => {
    const a = { id: "a", name: "web" };
    const b = { id: "b", name: "db" };
    expect(sameDockerRevokeStops([a, b], [b, a])).toBe(true);
    expect(sameDockerRevokeStops([], [])).toBe(true);
    expect(sameDockerRevokeStops([a], [a, b])).toBe(false);
    const renamed = { id: "c", name: "web" };
    expect(sameDockerRevokeStops([a], [renamed])).toBe(false);
  });
});

describe("the access list read again", () => {
  it("reads again on a changed digest, and on the first one only after a failed load", () => {
    expect(dockerAccessReadsAgain(3, 4, false)).toBe(true);
    expect(dockerAccessReadsAgain(4, 4, false)).toBe(false);
    expect(dockerAccessReadsAgain(4, 4, true)).toBe(false);
    expect(dockerAccessReadsAgain(null, 4, false)).toBe(false);
    expect(dockerAccessReadsAgain(null, 4, true)).toBe(true);
    expect(dockerAccessReadsAgain(4, null, true)).toBe(false);
  });
});

describe("a Revoke", () => {
  type Ask = Parameters<DockerRevokeFlow["ask"]>[0];
  const web = { id: "web", name: "shop-web" };
  const db = { id: "db", name: "shop-db" };
  const ok = <A>(value: A): DockerRevokeOutcome<A> => ({ kind: "ok", value });

  /** A flow whose previews answer in turn; `next()` resolves at its next dialog or settlement. */
  function harness(
    previews: ReadonlyArray<DockerRevokeOutcome<DockerRevokeStops>>,
    revoked: DockerRevokeOutcome<unknown> = ok(null),
  ) {
    const asks: Array<Ask> = [];
    const reports: Array<readonly [string, string | null]> = [];
    const revokes: Array<unknown> = [];
    let read = 0;
    let wake: (() => void) | null = null;
    const state = { visible: true, pending: false };
    const event = () => {
      const woken = wake;
      wake = null;
      woken?.();
    };
    const flow: DockerRevokeFlow = {
      inFlight: { current: false },
      preview: async () => previews[Math.min(read++, previews.length - 1)]!,
      revoke: async (input) => {
        revokes.push(input);
        return revoked;
      },
      ask: (request) => {
        asks.push(request);
        event();
      },
      report: (kind, reason) => reports.push([kind, reason]),
      visible: () => state.visible,
      setPending: (pending) => {
        state.pending = pending;
        if (!pending) event();
      },
    };
    const next = () => new Promise<void>((resolve) => (wake = resolve));
    return { flow, asks, reports, revokes, state, next, reads: () => read };
  }

  it("revokes once confirmed, reading what it stops again first", async () => {
    const h = harness([ok([web])]);
    let shown = h.next();
    expect(startDockerRevoke(h.flow, threadId, null)).toBe(true);
    await shown;
    expect(h.asks[0]).toMatchObject({ stops: [web], reason: null, changed: false });
    shown = h.next();
    h.asks[0]!.onConfirm();
    await shown;
    expect(h.reads()).toBe(2);
    expect(h.revokes).toEqual([{ threadId }]);
    expect(h.reports).toEqual([]);
    expect(h.flow.inFlight.current).toBe(false);
    expect(h.state.pending).toBe(false);
  });

  it("confirms again when what it would stop changed meanwhile", async () => {
    const h = harness([ok([web]), ok([web, db]), ok([db, web])]);
    let shown = h.next();
    startDockerRevoke(h.flow, threadId, [{ kind: "volume", id: "v1" }]);
    await shown;
    shown = h.next();
    h.asks[0]!.onConfirm();
    await shown;
    expect(h.revokes).toEqual([]);
    expect(h.asks[1]).toMatchObject({ stops: [web, db], changed: true });
    shown = h.next();
    h.asks[1]!.onConfirm();
    await shown;
    expect(h.revokes).toEqual([{ threadId, resources: [{ kind: "volume", id: "v1" }] }]);
  });

  it("still revokes when what it stops could not be read, saying why", async () => {
    const h = harness([{ kind: "failed", reason: "The Docker engine is not answering." }]);
    let shown = h.next();
    startDockerRevoke(h.flow, threadId, null);
    await shown;
    expect(h.asks[0]).toMatchObject({
      stops: null,
      reason: "The Docker engine is not answering.",
    });
    shown = h.next();
    h.asks[0]!.onConfirm();
    await shown;
    // Nothing to compare: it is not read again.
    expect(h.reads()).toBe(1);
    expect(h.revokes).toHaveLength(1);
  });

  it("never stays silent about a revoke that failed or may not have taken effect", async () => {
    for (const [revoked, report] of [
      [{ kind: "failed", reason: "Refused." }, ["failed", "Refused."]],
      [{ kind: "unknown" }, ["unknown", null]],
    ] as const) {
      const h = harness([ok([])], revoked);
      let shown = h.next();
      startDockerRevoke(h.flow, threadId, null);
      await shown;
      shown = h.next();
      h.asks[0]!.onConfirm();
      await shown;
      expect(h.reports).toEqual([report]);
      expect(h.flow.inFlight.current).toBe(false);
    }
  });

  it("runs one at a time: a second press starts nothing until the first is answered", async () => {
    const h = harness([ok([])]);
    const shown = h.next();
    expect(startDockerRevoke(h.flow, threadId, null)).toBe(true);
    expect(startDockerRevoke(h.flow, threadId, [{ kind: "container", id: "c" }])).toBe(false);
    await shown;
    expect(h.asks).toHaveLength(1);
    expect(h.reads()).toBe(1);
    // Cancelled (or dismissed): free again.
    h.asks[0]!.onCancel();
    expect(h.flow.inFlight.current).toBe(false);
    expect(h.state.pending).toBe(false);
    expect(startDockerRevoke(h.flow, threadId, null)).toBe(true);
  });

  it("revokes when the second read fails or goes unanswered, as the desktop does", async () => {
    for (const second of [{ kind: "failed", reason: "Down." }, { kind: "unknown" }] as const) {
      const h = harness([ok([web]), second]);
      let shown = h.next();
      startDockerRevoke(h.flow, threadId, null);
      await shown;
      shown = h.next();
      h.asks[0]!.onConfirm();
      await shown;
      expect(h.reads()).toBe(2);
      expect(h.revokes).toHaveLength(1);
    }
  });

  it("asks with nothing to say when the first read went unanswered", async () => {
    const h = harness([{ kind: "unknown" }]);
    const shown = h.next();
    startDockerRevoke(h.flow, threadId, null);
    await shown;
    expect(h.asks[0]).toMatchObject({ stops: null, reason: null, changed: false });
  });

  it("asks again about a changed list even once the sheet closed: a confirm is never dropped", async () => {
    const h = harness([ok([web]), ok([db]), ok([db])]);
    let shown = h.next();
    startDockerRevoke(h.flow, threadId, null);
    await shown;
    h.state.visible = false;
    shown = h.next();
    h.asks[0]!.onConfirm();
    await shown;
    expect(h.asks[1]).toMatchObject({ stops: [db], changed: true });
    expect(h.flow.inFlight.current).toBe(true);
  });

  it("revokes once however often its dialog reports the answer", async () => {
    const h = harness([ok([])]);
    let shown = h.next();
    startDockerRevoke(h.flow, threadId, null);
    await shown;
    shown = h.next();
    h.asks[0]!.onConfirm();
    h.asks[0]!.onConfirm();
    h.asks[0]!.onCancel();
    await shown;
    // Let a second, wrongly started revoke run if there were one.
    await Promise.resolve();
    expect(h.revokes).toHaveLength(1);
  });

  it("frees the next press when a read throws, and says a throwing revoke may not have worked", async () => {
    const h = harness([ok([])]);
    const thrown = { ...h.flow, preview: () => Promise.reject(new Error("gone")) };
    const settled = h.next();
    startDockerRevoke(thrown, threadId, null);
    await settled;
    expect(h.flow.inFlight.current).toBe(false);
    const g = harness([{ kind: "failed", reason: null }]);
    const failing = { ...g.flow, revoke: () => Promise.reject(new Error("gone")) };
    let shown = g.next();
    startDockerRevoke(failing, threadId, null);
    await shown;
    shown = g.next();
    g.asks[0]!.onConfirm();
    await shown;
    expect(g.reports).toEqual([["unknown", null]]);
    expect(g.flow.inFlight.current).toBe(false);
  });

  it("opens no dialog once the sheet closed, and frees the next press", async () => {
    const h = harness([ok([web])]);
    h.state.visible = false;
    const settled = h.next();
    startDockerRevoke(h.flow, threadId, null);
    await settled;
    expect(h.asks).toEqual([]);
    expect(h.revokes).toEqual([]);
    expect(h.flow.inFlight.current).toBe(false);
  });
});
