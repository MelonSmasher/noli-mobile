import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { openAddMachine } from "../connection/openAddMachine";
import { PullRequestRoutingSettings } from "../connection/PullRequestRoutingSettings";
import { useMeshCommands, useNodeView } from "../mesh/hooks";
import { IdentitySection, StateResetSection } from "../mesh/IdentitySections";
import { MachinesSection } from "../mesh/MachinesSection";
import { MESH_PRODUCT } from "../mesh/product";
import { NodeSection, ProblemNotice } from "../mesh/NodeSection";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { SettingsScreen } from "./components/SettingsScreen";

/**
 * Settings › Connections › Noli Mesh, in place of upstream's Environments page (section 7 of
 * .noli-port/PORT-PLAN.md): this phone's node, the paired machines, pairing, and the identity.
 */
export function SettingsEnvironmentsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const headerIconColor = useUniwindTheme()["--color-icon"];
  const view = useNodeView();
  const commands = useMeshCommands();

  return (
    <SettingsScreen
      title={MESH_PRODUCT}
      actions={[
        {
          accessibilityLabel: gt`Pair a machine`,
          icon: "plus",
          tintColor: headerIconColor,
          onPress: openAddMachine,
        },
      ]}
    >
      <ScrollView
        alwaysBounceVertical
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <ProblemNotice problem={commands.problem} onDismiss={commands.dismiss} />
        <StateResetSection status={view.status} commands={commands} />
        <NodeSection view={view} commands={commands} />
        <MachinesSection status={view.status} commands={commands} />
        <IdentitySection status={view.status} commands={commands} />
        <PullRequestRoutingSettings />
      </ScrollView>
    </SettingsScreen>
  );
}
