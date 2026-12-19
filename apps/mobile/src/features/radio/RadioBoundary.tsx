import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";

import { mobilePreferencesAtom } from "../../state/preferences";
import { RadioContext } from "./hooks";
import { getRadio } from "./radio";

/**
 * Provides the process's radio to `children` once the saved preferences have loaded, and renders
 * nothing until then. The radio is made here the first time, never at launch: only Labs and the
 * player mount a boundary.
 */
export function RadioBoundary(props: { readonly children: ReactNode }) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return null;
  return (
    <RadioContext value={getRadio(preferences.value.radio ?? null)}>{props.children}</RadioContext>
  );
}
