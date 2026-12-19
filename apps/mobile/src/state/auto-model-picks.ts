import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";

/**
 * Auto per new-task draft, as the desktop's `autoModelPicks`: the user's choice (Auto, or a model
 * they picked) for that draft, apart from its model selection. The draft keeps a concrete model as
 * Auto's fallback; Auto replaces it only in the first message sent. Kept in memory, as there.
 */
const autoModelChoicesAtom = Atom.make<ReadonlyMap<string, boolean>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:auto-model-choices"),
);

/** The draft's own choice: true for Auto, false for a model picked over it, undefined for none. */
export function useAutoModelChoice(draftKey: string | null): boolean | undefined {
  const choices = useAtomValue(autoModelChoicesAtom);
  return draftKey === null ? undefined : choices.get(draftKey);
}

/** Records the draft's choice; undefined forgets it, so the draft follows the setting again. */
export function setAutoModelChoice(draftKey: string, picked: boolean | undefined): void {
  const current = appAtomRegistry.get(autoModelChoicesAtom);
  if (current.get(draftKey) === picked) return;
  const next = new Map(current);
  if (picked === undefined) next.delete(draftKey);
  else next.set(draftKey, picked);
  appAtomRegistry.set(autoModelChoicesAtom, next);
}

/**
 * Whether the draft is on Auto: only where the server offers it (`ServerConfig.autoModel`), and
 * there by the draft's own choice, else by "Auto for new threads".
 */
export function resolveAutoModelPicked(input: {
  readonly offered: boolean;
  readonly choice: boolean | undefined;
  readonly forNewThreads: boolean;
}): boolean {
  return input.offered && (input.choice ?? input.forNewThreads);
}
