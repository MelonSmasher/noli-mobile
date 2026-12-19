import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";

/**
 * Every "add an environment" entry point leads here: Home's empty state, Settings › Environments,
 * the Environments sheet, a new task and a new project. Machines are added by pairing over Noli
 * Mesh (section 7 of .noli-port/PORT-PLAN.md), whose flow replaces this placeholder.
 */
export function openAddMachine(): void {
  Dialog.alert(
    m(msg("Pair a machine")),
    m(msg`Pairing over ${{ product: "Noli Mesh" }} is not in this build yet.`),
  );
}
