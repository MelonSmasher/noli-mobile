import type { DockerLane, EnvironmentId, ThreadId } from "@noli/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";

/**
 * The last lane each thread's Docker stream showed, by machine and thread, kept for the process
 * so a view that starts watching again shows it until the stream answers. A thread with no lane
 * has no entry.
 */
export const keptDockerLanesAtom = Atom.make<ReadonlyMap<string, DockerLane>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-thread-docker-lanes"),
);

export const keptDockerLaneKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
  `${environmentId}\u0000${threadId}`;

/** The map with one thread's lane recorded, or the same map when nothing changed. */
export function withKeptDockerLane(
  lanes: ReadonlyMap<string, DockerLane>,
  key: string,
  lane: DockerLane | null,
): ReadonlyMap<string, DockerLane> {
  if ((lanes.get(key) ?? null) === lane) return lanes;
  const next = new Map(lanes);
  if (lane === null) next.delete(key);
  else next.set(key, lane);
  return next;
}

/** Drops a forgotten machine's kept lanes, so pairing it again starts from its stream. */
export function clearKeptDockerLanesEnvironment(environmentId: string): void {
  appAtomRegistry.update(keptDockerLanesAtom, (lanes) => {
    const prefix = `${environmentId}\u0000`;
    if (![...lanes.keys()].some((key) => key.startsWith(prefix))) return lanes;
    return new Map([...lanes].filter(([key]) => !key.startsWith(prefix)));
  });
}
