import { useNavigation, type StaticScreenProps } from "@react-navigation/native";

import { licenceManifest } from "../licences/load";
import type { LicenceEntry } from "../licences/manifest";
import { AppText } from "../ui/AppText";
import { EmptyState } from "../ui/EmptyState";
import { Screen } from "../ui/Screen";

type Props = StaticScreenProps<Pick<LicenceEntry, "kind" | "name" | "version">>;

/**
 * One licence text. A link (`settings/about/licences/:kind/:name/:version`)
 * can name a package this build does not ship, e.g. a stale version, so an
 * unknown tuple shows that it is missing rather than failing to render.
 */
export function LicenceScreen({ route }: Props) {
  const navigation = useNavigation();
  const { kind, name, version } = route.params;
  const entry = licenceManifest.entries.find(
    (candidate) =>
      candidate.kind === kind && candidate.name === name && candidate.version === version,
  );
  const text = entry ? licenceManifest.texts[entry.textId] : undefined;
  if (!entry || text === undefined) {
    return (
      <Screen centred testID="licence.missing">
        <EmptyState
          title="Licence not found"
          detail={`This build doesn't include ${name} ${version} (${kind}), so it has no licence text for it.`}
          action={{
            label: "All licences",
            onPress: () => navigation.navigate("Settings", { screen: "Licences" }),
            testID: "licence.missing.list",
          }}
        />
      </Screen>
    );
  }
  return (
    <Screen>
      <AppText variant="footnote" weight="semibold">
        {entry.name} {entry.version} · {entry.license}
      </AppText>
      {entry.source ? (
        <AppText variant="label" tone="muted" selectable>
          {entry.source}
        </AppText>
      ) : null}
      <AppText variant="micro" mono selectable testID="licence.text">
        {text}
      </AppText>
    </Screen>
  );
}
