import { dockerResourcesInput, type DockerResourcesState } from "@noli/client-runtime/state/docker";
import type { ThreadStructureVisibleTurnItem } from "@noli/client-runtime/state/models";
import {
  dockerLaneId,
  type DockerLane,
  type DockerResource,
  type DockerResourceKey,
  type DockerResourcesSubscribeInput,
  type DockerRevokeAccessInput,
  type EnvironmentId,
  type ExecutionEnvironmentCapabilities,
  type ProjectId,
  type ThreadId,
} from "@noli/contracts";

/** Docker notices are system notices with this ID prefix (see the server's `DockerApprovals.notice`). */
const DOCKER_NOTICE_PREFIX = "turn-item:docker-notice:";
/** Refusals shown, newest first, as on the desktop. */
const NOTICES_SHOWN = 2;

export interface ThreadDockerSignals {
  /** Docker questions waiting for an answer in the thread. */
  readonly waiting: number;
  readonly notices: ReadonlyArray<{
    readonly id: string;
    readonly runId: string | null;
    readonly message: string;
  }>;
}

const NO_SIGNALS: ThreadDockerSignals = { waiting: 0, notices: [] };
// Read once per change of the thread's item list, not per render.
const signalsByItems = new WeakMap<
  ReadonlyArray<ThreadStructureVisibleTurnItem>,
  ThreadDockerSignals
>();

/** The desktop's `dockerThreadSignals`: waiting Docker requests, and the latest refusals. */
export function threadDockerSignals(
  items: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): ThreadDockerSignals {
  const known = signalsByItems.get(items);
  if (known !== undefined) return known;
  let waiting = 0;
  const notices: Array<ThreadDockerSignals["notices"][number]> = [];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const { item } = items[index]!;
    if (
      item.type === "approval_request" &&
      item.docker !== undefined &&
      item.status === "waiting"
    ) {
      waiting += 1;
    } else if (
      item.type === "system_notice" &&
      item.id.startsWith(DOCKER_NOTICE_PREFIX) &&
      notices.length < NOTICES_SHOWN
    ) {
      notices.push({ id: item.id, runId: item.runId, message: item.message });
    }
  }
  const signals = waiting === 0 && notices.length === 0 ? NO_SIGNALS : { waiting, notices };
  signalsByItems.set(items, signals);
  return signals;
}

/**
 * Whether the thread screen watches the thread's Docker lane: only on a machine that serves
 * Docker, while the screen is focused and the app in the foreground.
 */
export function watchesThreadDocker(input: {
  readonly servesDocker: boolean;
  readonly focused: boolean;
  readonly active: boolean;
}): boolean {
  return input.servesDocker && input.focused && input.active;
}

/**
 * What the thread's Docker stream subscribes to, or null when it must stay closed: the machine
 * doesn't serve Docker, the screen isn't focused, the app isn't in the foreground, or the
 * thread's project isn't known yet.
 */
export function threadDockerResourcesQuery(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly watch: boolean;
  /** The machine's: one that sends a digest of the thread's access to yours is asked for it. */
  readonly capabilities: ExecutionEnvironmentCapabilities | null | undefined;
}): {
  readonly environmentId: EnvironmentId;
  readonly input: DockerResourcesSubscribeInput;
} | null {
  if (!input.watch || input.projectId === null) return null;
  return {
    environmentId: input.environmentId,
    // Every view of the thread builds the same input, so they share one subscription.
    input: dockerResourcesInput({ kind: "thread", threadId: input.threadId }, input.capabilities),
  };
}

/** The thread's own lane of the machine's Docker resources, if it has one. */
export function threadDockerLane(
  state: Pick<DockerResourcesState, "lanes"> | null,
  threadId: ThreadId,
  projectId: ProjectId,
): DockerLane | null {
  const laneId = dockerLaneId({ kind: "thread", threadId, projectId });
  return state?.lanes.find((lane) => lane.id === laneId) ?? null;
}

/**
 * The lane to show: the stream's, once it has answered since a view started watching; until then,
 * and while no view watches, the last one seen for the thread, so the line and the sheet's
 * section don't drop out and come back each time the stream restarts.
 */
export function shownDockerLane(input: {
  /** The stream's answer, or null while it isn't open or hasn't answered yet. */
  readonly live: Pick<DockerResourcesState, "lanes"> | null;
  /** The stream failed: with no answer to show, the kept lane would be shown stale with no end. */
  readonly failed: boolean;
  readonly kept: DockerLane | null;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
}): { readonly lane: DockerLane | null; readonly fresh: boolean } {
  if (input.projectId === null) return { lane: null, fresh: false };
  if (input.live === null) {
    // Failed: no stale lane here, but the kept one stays for a view whose stream answers.
    return { lane: input.failed ? null : input.kept, fresh: false };
  }
  return { lane: threadDockerLane(input.live, input.threadId, input.projectId), fresh: true };
}

/** The lane's containers, running first, as the sheet lists them. */
export function threadDockerContainers(lane: DockerLane | null): ReadonlyArray<DockerResource> {
  if (lane === null) return [];
  const containers = lane.rows.filter((row) => row.kind === "container");
  return [
    ...containers.filter((row) => row.state === "running"),
    ...containers.filter((row) => row.state !== "running"),
  ];
}

/**
 * Whether this thread's Background work sheet is the top route: it covers half the thread screen,
 * and watches the same lane, so the screen's Docker line keeps watching under it.
 */
export function backgroundWorkSheetCovers(
  state: {
    readonly index: number;
    readonly routes: ReadonlyArray<{ readonly name: string; readonly params?: object | undefined }>;
  },
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean {
  const top = state.routes[state.index];
  const params = top?.params;
  return (
    top?.name === "ThreadBackgroundWork" &&
    params !== undefined &&
    "environmentId" in params &&
    "threadId" in params &&
    params.environmentId === environmentId &&
    params.threadId === threadId
  );
}

/**
 * Whether a thread has Docker work to show, as the desktop's block does: a lane with containers
 * (the phone lists only those), access to resources of yours (each with its Revoke), a waiting
 * request, or a refusal during its latest run.
 */
export function threadHasDocker(input: {
  readonly containers: number;
  /** Resources of yours the thread has access to; the status line, which shows none, leaves it out. */
  readonly shared?: number;
  readonly signals: ThreadDockerSignals;
  readonly latestRunId: string | null;
}): boolean {
  return (
    input.containers > 0 ||
    (input.shared ?? 0) > 0 ||
    input.signals.waiting > 0 ||
    input.signals.notices.some((notice) => notice.runId === input.latestRunId)
  );
}

/** Revoke's input: the resources named, or everything of yours the thread holds. */
export function dockerRevokeInput(
  threadId: ThreadId,
  resources: ReadonlyArray<DockerResourceKey> | null,
): DockerRevokeAccessInput {
  return {
    threadId,
    ...(resources === null ? {} : { resources: resources.map(({ kind, id }) => ({ kind, id })) }),
  };
}

/** Whether two previews would stop the same containers: a changed list is confirmed again. */
export function sameDockerRevokeStops(
  a: ReadonlyArray<{ readonly id: string }>,
  b: ReadonlyArray<{ readonly id: string }>,
): boolean {
  const ids = (stops: ReadonlyArray<{ readonly id: string }>) =>
    stops
      .map((stop) => stop.id)
      .sort()
      .join(" ");
  return ids(a) === ids(b);
}
