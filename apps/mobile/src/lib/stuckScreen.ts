import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../i18n/messages";
import type { LocalDataReset } from "./localDataReset";

/**
 * What the stuck-storage screen offers after a reset, or before one: the reset, while `resettable`
 * (storage stays closed on the vault's key), until one has succeeded; and a note on what happened.
 */
export function stuckScreenState(
  outcome: LocalDataReset | null,
  resettable: boolean,
  resolve: MessageResolver = m,
): { readonly offersReset: boolean; readonly note: string | null } {
  switch (outcome) {
    case null:
      return { offersReset: resettable, note: null };
    case "declined":
      // The vault's key still loads (or storage opened meanwhile, and the app replaces this screen).
      return {
        offersReset: false,
        note: resolve(
          msg("Noli can still read its data, so nothing was erased. Close Noli and open it again."),
        ),
      };
    case "failed":
      return {
        offersReset: resettable,
        note: resolve(msg("Noli couldn’t reset its data. Close Noli and open it again.")),
      };
    case "relaunch":
      return {
        offersReset: false,
        note: resolve(msg("Noli reset its data. Close Noli and open it again to continue.")),
      };
    case "retrying":
      return {
        offersReset: false,
        note: resolve(msg("Noli reset its data and is opening it again.")),
      };
  }
}

/** The reset's confirmation: what goes, what stays, and that the machines aren't touched. */
export function resetConfirmation(resolve: MessageResolver = m): {
  readonly title: string;
  readonly body: string;
} {
  return {
    title: resolve(msg("Reset local data?")),
    body: resolve(
      msg(
        "This erases this device’s cached chats, unsent drafts and messages, and settings. Paired machines and this device’s Mesh identity are kept, and nothing on your machines is affected.",
      ),
    ),
  };
}
