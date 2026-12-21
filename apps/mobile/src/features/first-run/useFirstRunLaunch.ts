import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useLayoutEffect, useRef, useState } from "react";

import { meshHasMachinesAtom } from "../../connection/mesh/machines";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useIncomingShare } from "../sharing/IncomingShareProvider";
import { decideFirstRunLaunch, firstRunHoldsSplash, launchShowsHomeOnly } from "./firstRunLaunch";

/**
 * Opens the first run once at launch on a fresh install (section 7 of .noli-port/PORT-PLAN.md),
 * where upstream opened its welcome. It runs inside the app, so after the storage gate. Returns
 * whether it is still deciding, so the splash screen can wait for the first route.
 */
export function useFirstRunLaunch(): boolean {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const hasMachines = useAtomValue(meshHasMachinesAtom);
  const share = useIncomingShare();
  const save = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const decision = decideFirstRunLaunch({
    firstRunCompleted: loaded ? preferences.value.firstRunCompleted === true : null,
    hasMachines: AsyncResult.isSuccess(hasMachines)
      ? hasMachines.value
      : AsyncResult.isFailure(hasMachines)
        ? "failed"
        : null,
    sharesKnown: !share.isLoading,
    pendingShare: share.pendingShare !== null,
  });
  const machinesUnreadable = AsyncResult.isFailure(hasMachines) ? hasMachines.cause : null;
  const decided = useRef(false);
  // Until the first run is on screen, the splash stays, so Home never shows under it first.
  const [routed, setRouted] = useState(false);

  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- chooses the first route once, as upstream's welcome did, even when loading outlasts the native splash
  useLayoutEffect(() => {
    if (decided.current || decision === "waiting") return;
    decided.current = true;
    if (machinesUnreadable !== null) {
      // Home's empty state still leads to pairing; this says why the first run didn't open.
      console.warn("[first-run] the stored Mesh machines could not be read", machinesUnreadable);
    }
    if (decision === "paired") void save({ firstRunCompleted: true });
    if (decision !== "show") return;
    whenRootNavigationReady(() => {
      if (launchShowsHomeOnly(rootNavigationRef.getRootState()?.routes)) {
        rootNavigationRef.navigate("FirstRun");
      }
      setRouted(true);
    });
  }, [decision, machinesUnreadable, save]);

  return firstRunHoldsSplash({
    decision,
    routed,
    preferencesFailed: AsyncResult.isFailure(preferences),
  });
}
