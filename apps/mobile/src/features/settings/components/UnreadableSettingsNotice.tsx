import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { Alert } from "react-native";

import { ListActionRow as SettingsActionRow } from "../../../components/ui/ListActionRow";
import {
  mobilePreferencesUnreadableAtom,
  resetMobilePreferences,
} from "../../../state/preferences";
import { useAtomCommand } from "../../../state/use-atom-command";
import { confirmResetSettings } from "../resetSettings";
import { SettingsSection } from "./SettingsSection";

/** While the stored settings can't be read, says why changes don't stick and offers the reset. */
export function UnreadableSettingsNotice() {
  const gt = useGT();
  const unreadable = useAtomValue(mobilePreferencesUnreadableAtom);
  const reset = useAtomCommand(resetMobilePreferences);
  if (!unreadable) return null;
  return (
    <SettingsSection
      title={gt`Noli can’t read its settings`}
      footer={gt`Until it can, Noli shows its defaults and won’t save changes to settings. Resetting replaces the stored settings with the defaults.`}
    >
      <SettingsActionRow
        icon="arrow.uturn.backward"
        label={gt`Reset settings…`}
        tone="danger"
        onPress={() =>
          confirmResetSettings(Alert.alert, () =>
            reset(undefined).then((result) => AsyncResult.isSuccess(result)),
          )
        }
      />
    </SettingsSection>
  );
}
