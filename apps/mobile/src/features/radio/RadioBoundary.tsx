import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";

import { mobilePreferencesAtom } from "../../state/preferences";
import { RadioContext } from "./hooks";
import { useBoundaryRadio } from "./instance";
import { processRadio } from "./radio";

/**
 * Provides the process's radio to `children` once the saved preferences have loaded. Only Labs
 * and the player mount one, so the radio is never made at launch (see `useBoundaryRadio`).
 */
export function RadioBoundary(props: { readonly children: ReactNode }) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences) ? (preferences.value.radio ?? null) : undefined;
  const radio = useBoundaryRadio(saved, processRadio);
  if (radio === null) return null;
  return <RadioContext value={radio}>{props.children}</RadioContext>;
}
