import type { DockerLane, EnvironmentId, ThreadId } from "@noli/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";

/** Each machine's threads' kept lanes, by thread. */
export type KeptDockerLanes = ReadonlyMap<string, ReadonlyMap<string, DockerLane>>;

/**
 * The last lane each thread's Docker stream showed, by machine and then thread, kept for the
 * process so a view that starts watching again shows it until the stream answers. A thread with
 * no lane has no entry.
 */
export const keptDockerLanesAtom = Atom.make<KeptDockerLanes>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-thread-docker-lanes"),
);

export const keptDockerLane = (
  lanes: KeptDockerLanes,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): DockerLane | null => lanes.get(environmentId)?.get(threadId) ?? null;

/** The lanes with one thread's recorded, or the same map when nothing changed. */
export function withKeptDockerLane(
  lanes: KeptDockerLanes,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  lane: DockerLane | null,
): KeptDockerLanes {
  if (keptDockerLane(lanes, environmentId, threadId) === lane) return lanes;
  const threads = new Map(lanes.get(environmentId));
  if (lane === null) threads.delete(threadId);
  else threads.set(threadId, lane);
  const next = new Map(lanes);
  if (threads.size === 0) next.delete(environmentId);
  else next.set(environmentId, threads);
  return next;
}

/** Drops a forgotten machine's kept lanes, so pairing it again starts from its stream. */
export function clearKeptDockerLanesEnvironment(environmentId: string): void {
  appAtomRegistry.update(keptDockerLanesAtom, (lanes) => {
    if (!lanes.has(environmentId)) return lanes;
    const next = new Map(lanes);
    next.delete(environmentId);
    return next;
  });
}
