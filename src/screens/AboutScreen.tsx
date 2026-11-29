import { useNavigation } from "@react-navigation/native";

import { readBuildInfo } from "../build-info";
import { CONTRACTS, versionRange } from "../contracts";
import { ListRow } from "../ui/ListRow";
import { ListSection } from "../ui/ListSection";
import { Screen } from "../ui/Screen";
import { ExtraRouteRows } from "./SettingsRoutes";

export function AboutScreen() {
  const navigation = useNavigation();
  const info = readBuildInfo();
  return (
    <Screen testID="about.screen">
      <ListSection title="This build">
        <ListRow label="Variant" detail={info.variant} detailTestID="about.variant" />
        <ListRow label="Version" detail={info.version} detailTestID="about.version" />
        <ListRow
          label="Native fingerprint"
          detail={info.nativeFingerprint ?? "Not embedded"}
          detailMono
          detailTestID="about.fingerprint"
        />
      </ListSection>
      <ListSection title="Noli contracts">
        <ListRow
          label="Contracts"
          detail={CONTRACTS.version}
          detailTestID="about.contracts.version"
        />
        <ListRow
          label="Contracts source"
          detail={CONTRACTS.sourceCommit}
          detailMono
          detailTestID="about.contracts.commit"
        />
        <ListRow
          label="Client schema SHA-256"
          detail={CONTRACTS.clientSchemaSha256}
          detailMono
          detailTestID="about.contracts.schema"
        />
        <ListRow
          label="Protocol"
          detail={`wire ${versionRange(CONTRACTS.wireVersions)} · UI API ${versionRange(CONTRACTS.uiApiVersions)}`}
          detailTestID="about.contracts.protocol"
        />
      </ListSection>
      <ListSection>
        <ListRow
          label="Open source licences"
          onPress={() => navigation.navigate("Settings", { screen: "Licences" })}
          testID="about.licences"
        />
        <ExtraRouteRows />
      </ListSection>
    </Screen>
  );
}
