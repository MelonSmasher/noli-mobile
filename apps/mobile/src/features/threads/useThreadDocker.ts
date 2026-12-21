import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadStructure } from "@noli/client-runtime/state/models";
import type {
  DockerAccessList,
  DockerLane,
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadId,
} from "@noli/contracts";
import { Atom } from "effect/reactivity";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { dockerEnvironment } from "../../state/docker";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { environmentThreadDetails } from "../../state/threads";
import {
  dockerAccessReadsAgain,
  shownDockerLane,
  threadDockerResourcesQuery,
  threadDockerSignals,
  type ThreadDockerSignals,
} from "./thread-docker";
import { keptDockerLane, keptDockerLanesAtom, withKeptDockerLane } from "./kept-docker-lanes";

const NO_STRUCTURE = Atom.make<EnvironmentThreadStructure | null>(null);
const NO_ITEMS: EnvironmentThreadStructure["projection"]["visibleTurnItems"] = [];

/**
 * The thread's own lane of its machine's Docker resources. The stream is opened only while
 * `watch` holds (see `watchesThreadDocker`), and dropped as soon as it doesn't; the last lane it
 * showed stands in until it answers again.
 */
export function useThreadDockerLane(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Null before the thread's shell loads: nothing is watched yet. */
  readonly projectId: ProjectId | null;
  readonly watch: boolean;
}): DockerLane | null {
  const query = useThreadDockerResourcesQuery(input);
  const resources = useEnvironmentQuery(query === null ? null : dockerEnvironment.resources(query));
  const kept = useAtomValue(keptDockerLanesAtom, (lanes) =>
    keptDockerLane(lanes, input.environmentId, input.threadId),
  );
  const shown = shownDockerLane({
    live: query === null ? null : resources.data,
    failed: query !== null && resources.failure !== null,
    kept,
    threadId: input.threadId,
    projectId: input.projectId,
  });
  const setKept = useAtomSet(keptDockerLanesAtom);
  const { lane, fresh } = shown;
  const { environmentId, threadId } = input;
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- remembers the stream's last answer outside the stream, which closes whenever no view watches, so the next view shows it until the stream answers again
  useEffect(() => {
    if (fresh) setKept((lanes) => withKeptDockerLane(lanes, environmentId, threadId, lane));
  }, [fresh, environmentId, threadId, lane, setKept]);
  return lane;
}

type ThreadDockerInput = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly watch: boolean;
};

/** The thread's lane subscription, the same for every view of it so they share it. */
function useThreadDockerResourcesQuery(input: ThreadDockerInput) {
  const capabilities = useEnvironmentServerConfig(input.environmentId)?.environment.capabilities;
  return threadDockerResourcesQuery({ ...input, capabilities });
}

/**
 * The resources of yours the thread has access to, read while it is watched; the last list read
 * stands in while it isn't, as the lane does. The lane carries a digest of that access, which
 * changes wherever it changed (here, another device, Full access): a new digest reads it again.
 */
export function useThreadDockerAccess(input: ThreadDockerInput): DockerAccessList | null {
  const query = useThreadDockerResourcesQuery(input);
  const resources = useEnvironmentQuery(query === null ? null : dockerEnvironment.resources(query));
  const access = useEnvironmentQuery(
    query === null
      ? null
      : dockerEnvironment.access({
          environmentId: input.environmentId,
          input: { threadId: input.threadId },
        }),
  );
  // Kept for this thread only: a hook that moved to another thread starts over.
  const target = `${input.environmentId}:${input.threadId}`;
  const [kept, setKept] = useState({ target, list: access.data });
  if (kept.target !== target) setKept({ target, list: access.data });
  else if (access.data !== null && access.data !== kept.list)
    setKept({ target, list: access.data });
  const digest = resources.data?.access ?? null;
  // The last digest seen, kept while not watched, so a change made meanwhile still reads again.
  const readAt = useRef({ target, digest });
  const readAgain = useEffectEvent((previous: number | null, next: number) => {
    if (dockerAccessReadsAgain(previous, next, access.failure !== null)) access.refresh();
  });
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- the access list is a server query; a new digest from the lane reads it again
  useEffect(() => {
    if (digest === null) return;
    const previous = readAt.current.target === target ? readAt.current.digest : null;
    readAt.current = { target, digest };
    readAgain(previous, digest);
  }, [target, digest]);
  // A list that fails to load shows nothing to revoke, as the lane drops its kept copy on failure.
  if (access.failure !== null) return null;
  return access.data ?? (kept.target === target ? kept.list : null);
}

/** The thread's waiting Docker requests and latest refusals; read only for a ref. */
export function useThreadDockerSignals(ref: ScopedThreadRef | null): ThreadDockerSignals {
  return useAtomValue(
    ref === null ? NO_STRUCTURE : environmentThreadDetails.quietThreadAtom(ref),
    (structure) => threadDockerSignals(structure?.projection.visibleTurnItems ?? NO_ITEMS),
  );
}
