import { ActivityIndicator, StyleSheet, View } from "react-native";

import { AppText, type TextTone } from "./AppText";
import { RADII, SPACE } from "./metrics";
import { StaleLabel } from "./StaleLabel";
import { useTheme, type MobileColors } from "./theme";

/**
 * The connection vocabulary every surface uses. The supervisor that decides
 * the state lives in the Noli client; these rules bind
 * it: cached data never shows a live tone, and a failed subscription is
 * "Connection failed", never "Reconnecting" (T3 `connection-runtime.md:46-58`).
 */
export type ConnectionStatus =
  | { readonly kind: "connected" }
  | { readonly kind: "connecting" }
  | { readonly kind: "reconnecting" }
  /** Showing cached data; `lastUpdatedAt` is the last successful read, if any. */
  | { readonly kind: "offline"; readonly lastUpdatedAt: number | null }
  | { readonly kind: "sleeping" }
  | { readonly kind: "needsSignIn" }
  | { readonly kind: "awaitingApproval" }
  | { readonly kind: "updateRequired" }
  /** Connected, but the machine's agent runtime isn't set up (`ServerInfo.omp_setup`). */
  | { readonly kind: "setupNeeded" }
  | { readonly kind: "upgradingDatabase" }
  | { readonly kind: "revoked" }
  /** The machine answers with a different key than the one this phone pinned. */
  | { readonly kind: "keyChanged" }
  | { readonly kind: "connectionFailed" }
  | { readonly kind: "notSupported" };

export type ConnectionKind = ConnectionStatus["kind"];
export type ConnectionTone = "ok" | "accent" | "muted" | "warn" | "bad";

export interface ConnectionPresentation {
  readonly label: string;
  readonly tone: ConnectionTone;
  /** In-progress states show a spinner instead of a dot. */
  readonly busy: boolean;
}

export const CONNECTION_VOCABULARY: Readonly<Record<ConnectionKind, ConnectionPresentation>> = {
  connected: { label: "Connected", tone: "ok", busy: false },
  connecting: { label: "Connecting", tone: "accent", busy: true },
  reconnecting: { label: "Reconnecting", tone: "accent", busy: true },
  offline: { label: "Offline", tone: "muted", busy: false },
  sleeping: { label: "Sleeping", tone: "muted", busy: false },
  needsSignIn: { label: "Needs sign-in", tone: "warn", busy: false },
  awaitingApproval: { label: "Awaiting approval", tone: "warn", busy: false },
  updateRequired: { label: "Update required", tone: "warn", busy: false },
  setupNeeded: { label: "Setup needed", tone: "warn", busy: false },
  upgradingDatabase: { label: "Upgrading database", tone: "accent", busy: true },
  revoked: { label: "Revoked", tone: "bad", busy: false },
  keyChanged: { label: "Key changed", tone: "bad", busy: false },
  connectionFailed: { label: "Connection failed", tone: "bad", busy: false },
  notSupported: { label: "Not supported", tone: "bad", busy: false },
};

const FILL: Record<ConnectionTone, keyof MobileColors> = {
  ok: "okSoft",
  accent: "accentSoft",
  muted: "groupedSection",
  warn: "warnSoft",
  bad: "badSoft",
};
const TEXT: Record<ConnectionTone, TextTone> = {
  ok: "ok",
  accent: "accent",
  muted: "muted",
  warn: "warn",
  bad: "bad",
};

export function ConnectionDot({ status }: { readonly status: ConnectionStatus }) {
  const { colors } = useTheme();
  const { tone, busy, label } = CONNECTION_VOCABULARY[status.kind];
  if (busy) {
    return <ActivityIndicator size="small" color={colors.accent} accessibilityLabel={label} />;
  }
  return (
    <View accessibilityLabel={label} style={[styles.dot, { backgroundColor: colors[tone] }]} />
  );
}

export interface ConnectionStatusPillProps {
  readonly status: ConnectionStatus;
  readonly testID?: string;
}

/** The status word with its dot or spinner; offline adds "Last updated …". */
export function ConnectionStatusPill({ status, testID }: ConnectionStatusPillProps) {
  const { colors } = useTheme();
  const { label, tone } = CONNECTION_VOCABULARY[status.kind];
  return (
    <View style={styles.row} testID={testID}>
      <View style={[styles.pill, { backgroundColor: colors[FILL[tone]] }]}>
        <ConnectionDot status={status} />
        <AppText variant="label" weight="semibold" tone={TEXT[tone]}>
          {label}
        </AppText>
      </View>
      {status.kind === "offline" && status.lastUpdatedAt !== null ? (
        <StaleLabel at={status.lastUpdatedAt} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, flexWrap: "wrap" },
  pill: {
    minHeight: 26,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    paddingHorizontal: SPACE.sm,
    borderRadius: RADII.pill,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
