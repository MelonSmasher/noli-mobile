import type { EnvironmentId, ServerConfig } from "@noli/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react-native";

import { m } from "../i18n/messages";
import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom } from "./server";

/** Whether a machine serves `threadReferences.*`; no reference call goes to one that does not. */
export const servesThreadReferences = (config: ServerConfig | null | undefined) =>
  config?.environment.capabilities.threadReferences === true;

/** What a machine's config says about live thread references; unknown before it loads. */
export function threadReferenceSupport(
  environmentId: EnvironmentId,
): "serves" | "refuses" | "unknown" {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  if (config === undefined) return "unknown";
  return servesThreadReferences(config) ? "serves" : "refuses";
}

/**
 * Whether a send may go on to the outbox with a reference to this machine's threads: only a
 * machine known to refuse them stops it. One whose config hasn't loaded, offline say, is checked
 * again at delivery.
 */
export function readServesThreadReferences(environmentId: EnvironmentId): boolean {
  return threadReferenceSupport(environmentId) !== "refuses";
}

/** A machine's name for a message about its threads. */
export function threadReferenceMachineLabel(environmentId: EnvironmentId): string {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.label ??
    m(msg("the other machine"))
  );
}

const sameNames = (
  previous: ReadonlyMap<EnvironmentId, string>,
  next: ReadonlyMap<EnvironmentId, string>,
) => previous.size === next.size && [...next].every(([id, label]) => previous.get(id) === label);

/**
 * The other machines whose threads a thread on `environmentId` can reference live, by name: both
 * ends must serve references. None for `null`.
 */
export const referenceableEnvironmentsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    const configs = get(environmentServerConfigsAtom);
    const next = new Map<EnvironmentId, string>();
    if (environmentId !== null && servesThreadReferences(configs.get(environmentId))) {
      for (const [id, config] of configs) {
        if (id !== environmentId && servesThreadReferences(config)) {
          next.set(id, config.environment.label);
        }
      }
    }
    const previous = Option.getOrNull(get.self<ReadonlyMap<EnvironmentId, string>>());
    return previous !== null && sameNames(previous, next) ? previous : next;
  }).pipe(Atom.withLabel(`thread-references:referenceable:${environmentId}`)),
);
