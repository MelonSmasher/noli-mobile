import { T, useGT } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";

import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@noli/contracts";
import { Fragment, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { LocalEnvironmentList } from "./LocalEnvironmentList";
import { openAddMachine } from "./openAddMachine";
import { PullRequestRoutingSettings } from "./PullRequestRoutingSettings";
import { LinkedEnvironmentsSection } from "./LinkedEnvironmentsSection";

export function ConnectionsRouteScreen() {
  const gt = useGT();
  const {
    connectedEnvironments,
    onReconnectEnvironment,
    onRemoveEnvironmentPress,
    onSetEnvironmentEnabled,
    onSetEnvironmentPinned,
  } = useRemoteConnections();
  const pinnedEnvironments = connectedEnvironments.filter((environment) => environment.isPinned);
  const unpinnedEnvironments = connectedEnvironments.filter((environment) => !environment.isPinned);
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [expandedId, setExpandedId] = useState<EnvironmentId | null>(null);
  const handleToggle = (environmentId: EnvironmentId) => {
    setExpandedId((prev) => (prev === environmentId ? null : environmentId));
  };
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={gt`Environments`}
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel={gt`Close environments`}
        actions={[
          {
            accessibilityLabel: gt`Add environment`,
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
        <View collapsable={false} className="gap-5">
          {pinnedEnvironments.length > 0 ? (
            <View collapsable={false} className="gap-3">
              <View className="px-1">
                <Text className="text-sm font-noli-bold uppercase text-foreground-muted">
                  <T context="section heading for pinned environments">Pinned</T>
                </Text>
              </View>
              <LocalEnvironmentList
                environments={pinnedEnvironments}
                expandedId={expandedId}
                onToggle={handleToggle}
                onReconnect={onReconnectEnvironment}
                onRemove={onRemoveEnvironmentPress}
                onSetEnabled={onSetEnvironmentEnabled}
                onSetPinned={onSetEnvironmentPinned}
              />
            </View>
          ) : null}
          {unpinnedEnvironments.length > 0 || pinnedEnvironments.length === 0 ? (
            <View
              collapsable={false}
              className={pinnedEnvironments.length > 0 ? "gap-3" : undefined}
            >
              {pinnedEnvironments.length > 0 ? (
                <View className="px-1">
                  <Text className="text-sm font-noli-bold uppercase text-foreground-muted">
                    <T context="section heading for unpinned environments">Other environments</T>
                  </Text>
                </View>
              ) : null}
              <LocalEnvironmentList
                environments={unpinnedEnvironments}
                expandedId={expandedId}
                onToggle={handleToggle}
                onReconnect={onReconnectEnvironment}
                onRemove={onRemoveEnvironmentPress}
                onSetEnabled={onSetEnvironmentEnabled}
                onSetPinned={onSetEnvironmentPinned}
              />
            </View>
          ) : null}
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
