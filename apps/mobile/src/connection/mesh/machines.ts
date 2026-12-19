import type { EnvironmentId } from "@noli/contracts";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { environmentCatalog } from "../catalog";

/**
 * The user's Forget, enable switch and Retry for a paired machine. The registry neither removes a
 * platform registration nor saves its switch, and a retry needs a fresh grant first, so the follower
 * owns all three (section 5.2 of PORT-PLAN.md). Until then they are the catalog's own commands.
 */
export const forgetMachine = environmentCatalog.remove;
export const setMachineEnabled = environmentCatalog.setEnabled;
export const retryMachine = environmentCatalog.retryNow;

/** Asks before Forget. The follower's version first says how many unsent items Forget deletes. */
export function confirmForgetMachine(
  machine: { readonly environmentId: EnvironmentId; readonly label: string },
  forget: () => void,
): void {
  const label = machine.label;
  Dialog.alert(
    m(msg("Remove from this device?")),
    m(
      msg`Forget ${{ name: label }} and its cached threads on this device. Switch it off instead to keep it saved.`,
    ),
    [
      { text: m(msg("Cancel")), style: "cancel" },
      { text: m(msg("Remove")), style: "destructive", onPress: forget },
    ],
  );
}
