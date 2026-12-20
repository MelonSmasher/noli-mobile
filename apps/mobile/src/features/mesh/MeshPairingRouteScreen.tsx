import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import type { Pairing } from "../../../modules/noli-mesh";
import { retryPairedMachine } from "../../connection/mesh/machines";
import { useAtomCommand } from "../../state/use-atom-command";
import { PairingFlow } from "./PairingFlow";

/**
 * The pairing sheet: the pairing flow in a sheet, as Settings and `openAddMachine` open it. It
 * closes back to where it was opened once the pairing completes. `again` names a machine that
 * refused this phone, which the flow pairs again (`openPairAgain`).
 */
export function MeshPairingRouteScreen({
  route,
}: StaticScreenProps<{ readonly again?: string } | undefined>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const retryPaired = useAtomCommand(retryPairedMachine, "mesh retry paired machine");
  const again = route.params?.again;
  const done = (pairing: Pairing) => {
    // Paired again: asked again now, not at the next foreground, so its refusal goes. Only the
    // machine the row named: the user may have paired another one instead.
    if (again !== undefined && pairing.instance_id === again) void retryPaired(again);
    if (navigation.canGoBack()) navigation.goBack();
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={gt`Pair a machine`}
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel={gt`Close pairing`}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <PairingFlow onDone={done} scanCodes again={again} />
      </ScrollView>
    </View>
  );
}
