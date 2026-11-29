import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";

import { licenceManifest } from "../licences/load";
import { ListRow } from "../ui/ListRow";
import { useTheme } from "../ui/theme";

export function LicencesScreen() {
  const navigation = useNavigation();
  const { colors } = useTheme();
  return (
    <LegendList
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: colors.screen }}
      data={licenceManifest.entries}
      estimatedItemSize={52}
      keyExtractor={(entry) => `${entry.kind}:${entry.name}@${entry.version}`}
      recycleItems
      renderItem={({ item }) => (
        <ListRow
          label={`${item.name} ${item.version}`}
          detail={item.license}
          onPress={() =>
            navigation.navigate("Settings", {
              screen: "Licence",
              params: { name: item.name, version: item.version, kind: item.kind },
            })
          }
          testID={`licences.item.${item.kind}:${item.name}@${item.version}`}
        />
      )}
      testID="licences.list"
    />
  );
}
