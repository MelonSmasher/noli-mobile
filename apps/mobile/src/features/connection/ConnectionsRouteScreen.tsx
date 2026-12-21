import { useGT } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";

import { useNavigation } from "@react-navigation/native";
import { Fragment } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { useMeshCommands, useNodeView } from "../mesh/hooks";
import { StateResetSection } from "../mesh/IdentitySections";
import { MachinesSection } from "../mesh/MachinesSection";
import { NodeSection, ProblemNotice } from "../mesh/NodeSection";
import { openAddMachine } from "./openAddMachine";
import { PullRequestRoutingSettings } from "./PullRequestRoutingSettings";
import { LinkedEnvironmentsSection } from "./LinkedEnvironmentsSection";
import { MESH_PRODUCT } from "../mesh/product";

/** The machines sheet: this phone's node and its Noli Mesh machines, as in Settings. */
export function ConnectionsRouteScreen() {
  const gt = useGT();
  const { connectedEnvironments } = useRemoteConnections();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const view = useNodeView();
  const commands = useMeshCommands();
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={MESH_PRODUCT}
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel={gt`Close machines`}
        actions={[
          {
            accessibilityLabel: gt`Pair a machine`,
            icon: "plus",
            onPress: openAddMachine,
          },
        ]}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
          paddingHorizontal: 20,
          paddingTop: 16,
        }}
      >
        <View collapsable={false} className="gap-6">
          <ProblemNotice problem={commands.problem} onDismiss={commands.dismiss} />
          <NodeSection view={view} commands={commands} />
          <StateResetSection status={view.status} commands={commands} />
          <MachinesSection status={view.status} commands={commands} showDetails={false} />
        </View>
        {connectedEnvironments
          .filter((environment) => environment.connectionState === "connected")
          .map((environment) => (
            <Fragment key={environment.environmentId}>
              <LinkedEnvironmentsSection
                environmentId={environment.environmentId}
                environmentLabel={environment.environmentLabel}
              />
            </Fragment>
          ))}
        <PullRequestRoutingSettings />
      </ScrollView>
    </View>
  );
}
