import { useMemo, useState } from "react";
import { Image, StyleSheet } from "react-native";

import { ProjectBadge, ProjectIcon, PROJECT_ICON_POINTS } from "../projects/ProjectIcon";
import { pngSize } from "../projects/model/icons";
import type { ProjectUsageRow } from "./usage-projects";

/** Compact fleet thumbnails are retained with the dated Metrics snapshot, including offline. */
export function ProjectUsageIcon({ row }: { readonly row: ProjectUsageRow }) {
  const asset = row.metadata?.icon;
  const uri = useMemo(() => {
    if (
      !asset ||
      typeof asset.source_hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(asset.source_hash) ||
      typeof asset.data_url !== "string" ||
      asset.data_url.length > 16_384
    )
      return null;
    const size = pngSize(asset.data_url);
    return size?.width === 32 && size.height === 32 ? asset.data_url : null;
  }, [asset]);
  const [failed, setFailed] = useState<string | null>(null);
  const testID = `metrics.project.${row.key}.icon`;
  if (uri && failed !== uri) {
    return (
      <Image
        source={{ uri }}
        resizeMode="contain"
        onError={() => setFailed(uri)}
        accessible={false}
        accessibilityIgnoresInvertColors
        style={styles.image}
        testID={`${testID}.image`}
      />
    );
  }
  if (row.checkout) {
    return (
      <ProjectIcon
        machineId={row.checkout.machineId}
        project={row.checkout.project}
        size="small"
        testID={testID}
      />
    );
  }
  return (
    <ProjectBadge
      name={row.metadata?.name ?? row.label}
      identity={row.key === "unassigned" ? null : (row.metadata?.repository_key ?? row.key)}
      size="small"
      testID={testID}
    />
  );
}

const styles = StyleSheet.create({
  image: { width: PROJECT_ICON_POINTS.small, height: PROJECT_ICON_POINTS.small, borderRadius: 6 },
});
