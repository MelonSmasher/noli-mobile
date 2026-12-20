import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadStructure } from "@noli/client-runtime/state/models";
import type {
  DockerLane,
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadId,
} from "@noli/contracts";
import { Atom } from "effect/reactivity";

import { dockerEnvironment } from "../../state/docker";
import { useEnvironmentQuery } from "../../state/query";
import { environmentThreadDetails } from "../../state/threads";
import {
  threadDockerLane,
  threadDockerResourcesQuery,
  threadDockerSignals,
  type ThreadDockerSignals,
} from "./thread-docker";

const NO_STRUCTURE = Atom.make<EnvironmentThreadStructure | null>(null);
const NO_ITEMS: EnvironmentThreadStructure["projection"]["visibleTurnItems"] = [];

/**
 * The thread's own lane of its machine's Docker resources. The stream is opened only while
 * `watch` holds (see `watchesThreadDocker`), and dropped as soon as it doesn't.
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
  return input.projectId === null
    ? null
    : threadDockerLane(resources.data, input.threadId, input.projectId);
}

/** The thread's waiting Docker requests and latest refusals; read only for a ref. */
export function useThreadDockerSignals(ref: ScopedThreadRef | null): ThreadDockerSignals {
  return useAtomValue(
    ref === null ? NO_STRUCTURE : environmentThreadDetails.quietThreadAtom(ref),
    (structure) => threadDockerSignals(structure?.projection.visibleTurnItems ?? NO_ITEMS),
  );
}
