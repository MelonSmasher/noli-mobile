import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadStructure } from "@noli/client-runtime/state/models";
import type {
  DockerLane,
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadId,
} from "@noli/contracts";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { dockerEnvironment } from "../../state/docker";
import { useEnvironmentQuery } from "../../state/query";
import { environmentThreadDetails } from "../../state/threads";
import {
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
  const query = threadDockerResourcesQuery(input);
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

/** The thread's waiting Docker requests and latest refusals; read only for a ref. */
export function useThreadDockerSignals(ref: ScopedThreadRef | null): ThreadDockerSignals {
  return useAtomValue(
    ref === null ? NO_STRUCTURE : environmentThreadDetails.quietThreadAtom(ref),
    (structure) => threadDockerSignals(structure?.projection.visibleTurnItems ?? NO_ITEMS),
  );
}
