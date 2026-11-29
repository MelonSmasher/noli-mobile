import type { NavigationContainerRefWithCurrent, ParamListBase } from "@react-navigation/native";
import { useEffect, useRef } from "react";

import type { MeshError, StatusSnapshot } from "../../../modules/noli-runtime";
import { useNodeStart, useNodeStatus } from "./hooks";
import { useMeshPort } from "./port";

/** Lets a launch settle (and a deep link land) before a modal covers Home. */
const PRESENT_DELAY_MS = 600;

/**
 * Whether this launch needs the user before anything else: the node couldn't
 * open (locked or unavailable keys, unreadable state, an unfinished reset), or
 * Mesh Core replaced this phone's identity. A first launch with nothing
 * paired is not one of them: Home's empty state offers pairing, and the node
 * cold-starts on its own when the user left it on.
 */
export function needsRecovery(snapshot: StatusSnapshot | null, startError: MeshError | null) {
  if (startError && startError.code !== "cancelled") return true;
  return snapshot?.status.state_reset !== undefined;
}

export interface FirstRunGateProps {
  readonly navigationRef: NavigationContainerRefWithCurrent<ParamListBase>;
}

/**
 * Opens this process's mesh node (once; a reload finds it open, and a node
 * the user left on reconnects with its saved enrolment), then presents
 * onboarding over Home once per JavaScript runtime when recovery needs the
 * user.
 */
export function FirstRunGate({ navigationRef }: FirstRunGateProps) {
  const port = useMeshPort();
  const snapshot = useNodeStatus(port);
  const { error } = useNodeStart(port);
  const needed = needsRecovery(snapshot, error);
  const presented = useRef(false);
  useEffect(() => {
    if (!needed || presented.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (presented.current || !navigationRef.isReady()) return;
        if (navigationRef.getCurrentRoute()?.name !== "Home") return;
        presented.current = true;
        navigationRef.navigate("Onboarding");
      }, PRESENT_DELAY_MS);
    };
    attempt();
    // Not on Home yet (a deep link, a sheet): try again once navigation settles there.
    const unsubscribe = navigationRef.addListener("state", attempt);
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [needed, navigationRef]);
  return null;
}
