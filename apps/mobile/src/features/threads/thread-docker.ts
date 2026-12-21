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
  /** Resources of yours the thread has access to, each with its Revoke in the sheet. */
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

/**
 * Whether a lane's access digest reads the access list again: a digest that changed, or the first
 * one seen when the list failed to load (as while Docker was down).
 */
export function dockerAccessReadsAgain(
  previous: number | null,
  digest: number | null,
  failed: boolean,
): boolean {
  if (digest === null || previous === digest) return false;
  return previous !== null || failed;
}

export type DockerRevokeStops = ReadonlyArray<{ readonly id: string; readonly name: string }>;

/** A command's outcome, as Revoke reads it. */
export type DockerRevokeOutcome<A> =
  | { readonly kind: "ok"; readonly value: A }
  | { readonly kind: "failed"; readonly reason: string | null }
  /** Interrupted, or sent with no answer: it may or may not have taken effect. */
  | { readonly kind: "unknown" };

export interface DockerRevokeFlow {
  /** Set while a Revoke runs, from its press until its dialog is answered or dismissed. */
  readonly inFlight: { current: boolean };
  readonly preview: (
    input: DockerRevokeAccessInput,
  ) => Promise<DockerRevokeOutcome<DockerRevokeStops>>;
  readonly revoke: (input: DockerRevokeAccessInput) => Promise<DockerRevokeOutcome<unknown>>;
  /** Asks to confirm, answering through `onConfirm` or `onCancel` (a dismissal included). */
  readonly ask: (request: {
    /** Null: the preview could not be read; `reason` says why when known. */
    readonly stops: DockerRevokeStops | null;
    readonly reason: string | null;
    /** What Revoke would stop changed since the dialog showed it. */
    readonly changed: boolean;
    readonly onConfirm: () => void;
    readonly onCancel: () => void;
  }) => void;
  /** A revoke that failed, or whose outcome is unknown: never silent, it is a security action. */
  readonly report: (outcome: "failed" | "unknown", reason: string | null) => void;
  /** False once the sheet closed: a late preview opens no dialog over another screen. */
  readonly visible: () => boolean;
  readonly setPending: (pending: boolean) => void;
}

/**
 * Revoke, as the desktop's: it confirms which of the thread's own containers stop with it, reads
 * that again before revoking, and confirms a changed list again. A list that could not be read
 * still revokes; the thread is told what it couldn't stop. One at a time: a second press while
 * one runs starts nothing.
 */
export function startDockerRevoke(
  flow: DockerRevokeFlow,
  threadId: ThreadId,
  resources: ReadonlyArray<DockerResourceKey> | null,
): boolean {
  if (flow.inFlight.current) return false;
  flow.inFlight.current = true;
  flow.setPending(true);
  const input = dockerRevokeInput(threadId, resources);
  const settle = () => {
    flow.inFlight.current = false;
    flow.setPending(false);
  };
  const ask = (stops: DockerRevokeStops | null, reason: string | null, changed: boolean) => {
    // Only the first question waits on the sheet: a changed list after a confirm is asked again
    // wherever the person is, so a confirmed Revoke is never dropped unsaid.
    if (!changed && !flow.visible()) return settle();
    // Each dialog is answered once, however its host reports it.
    let answered = false;
    const once = (answer: () => void) => () => {
      if (answered) return;
      answered = true;
      answer();
    };
    flow.ask({
      stops,
      reason,
      changed,
      onConfirm: once(() => void confirm(stops)),
      onCancel: once(settle),
    });
  };
  const confirm = async (stops: DockerRevokeStops | null) => {
    try {
      if (stops !== null) {
        const check = await flow.preview(input);
        if (check.kind === "ok" && !sameDockerRevokeStops(check.value, stops)) {
          return ask(check.value, null, true);
        }
      }
      const result = await flow.revoke(input);
      settle();
      if (result.kind !== "ok") {
        flow.report(result.kind, result.kind === "failed" ? result.reason : null);
      }
    } catch {
      // A command that threw: whether it took effect is unknown, and said so.
      settle();
      flow.report("unknown", null);
    }
  };
  void flow
    .preview(input)
    .then(
      (first) =>
        ask(
          first.kind === "ok" ? first.value : null,
          first.kind === "failed" ? first.reason : null,
          false,
        ),
      settle,
    );
  return true;
}
