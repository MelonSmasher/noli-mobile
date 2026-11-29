import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { ReactNode } from "react";

import { useServer } from "../data";
import { isRevoked } from "../features/onboarding/machines";
import { EmptyState } from "../ui/EmptyState";
import { Screen } from "../ui/Screen";
import { openedByLink } from "./deep-links";

/*
 * A link opens a machine-scoped route only under a current pairing.
 * A machine this phone holds no pairing for (never
 * paired, or forgotten) is the route's own Not paired state; a machine that
 * revoked this phone is refused here, before the route shows cached history
 * or offers any control, and says so. Routes reached inside the app are not
 * affected: the link marker exists only on routes a link opened.
 */

export interface MachineParams extends Record<string, unknown> {
  readonly machine: string;
}

/** Why a link to `params.machine` can't open, or `null` when it can. */
export function useLinkRefusal(params: MachineParams): "revoked" | null {
  const server = useServer(params.machine);
  if (!openedByLink(params)) return null;
  return server && isRevoked(server.connection) ? "revoked" : null;
}

export function RevokedLinkState({ machine }: { readonly machine: string }) {
  const navigation = useNavigation();
  const label = useServer(machine)?.label ?? machine;
  return (
    <Screen centred testID="link.revoked">
      <EmptyState
        title="Pairing revoked"
        detail={`${label} no longer accepts this phone, so this link can't open. Nothing was opened or changed. To control ${label} again, forget it in Settings → Machines & Noli Mesh and pair again.`}
        action={{
          label: "Return home",
          onPress: () => navigation.dispatch(StackActions.popTo("Home")),
          testID: "link.revoked.home",
        }}
      />
    </Screen>
  );
}

/** `Target`, refusing a link to a machine that revoked this phone. */
export function linkGuarded<P extends MachineParams>(
  Target: (props: StaticScreenProps<P>) => ReactNode,
): (props: StaticScreenProps<P>) => ReactNode {
  function LinkGuarded(props: StaticScreenProps<P>) {
    const refusal = useLinkRefusal(props.route.params);
    if (refusal === "revoked") return <RevokedLinkState machine={props.route.params.machine} />;
    return <Target {...props} />;
  }
  LinkGuarded.displayName = `LinkGuarded(${Target.name || "Screen"})`;
  return LinkGuarded;
}
