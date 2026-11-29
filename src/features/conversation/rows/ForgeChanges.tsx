import {
  approvalPayloadFields,
  approvalText,
  forgeChange,
  FORGE_PROVIDER_NAME,
  repositoryIdentifier,
  resourceIdentifier,
  resourceLabel,
  type ForgeChange,
} from "@melonsmasher/noli-presentation/forge";
import type { ForgeChangeEntry } from "@melonsmasher/noli-presentation/timeline";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { NoliIcon } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { LABEL_INSET, RowHead } from "../parts";
import { openLink } from "../markdown/Markdown";
import { linkTarget } from "../markdown/links";
import { useDisclosure } from "../state/timeline-state";

function approval(entry: ForgeChangeEntry) {
  const body = entry.item.body;
  if (body.kind !== "input" || body.prompt.kind !== "forge_approval")
    throw new Error("A forge change row needs its forge approval input.");
  return body.prompt.approval;
}

/**
 * The wall clock while any awaiting write has a deadline, so a timeline copy
 * that outlives its approval window shows it expired (desktop deadline-clock).
 * No timer runs when nothing is pending.
 */
function useDeadlineNow(deadlines: readonly number[]): number {
  const [now, setNow] = useState(Date.now);
  const next = deadlines.filter((deadline) => deadline > now).sort((a, b) => a - b)[0];
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [next]);
  return now;
}

function ChangeRow({
  entry,
  change,
}: {
  readonly entry: ForgeChangeEntry;
  readonly change: ForgeChange;
}) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useDisclosure(`forge:${entry.id}`);
  const operation = approval(entry).operation;
  const provider = FORGE_PROVIDER_NAME[change.provider];
  // A pending write is decided in the message dock; its glyph says where.
  const status = {
    kind: change.status,
    label:
      change.outcome === "awaiting"
        ? `${change.description}. Review it in the message dock`
        : change.description,
  };
  return (
    <View testID={`forge.${entry.id}`}>
      <RowHead
        // The forge's own mark names where the write goes; it carries no status.
        icon={<NoliIcon name={change.provider} size={16} color={colors.text2} />}
        status={status}
        open={expanded}
        onToggle={() => setExpanded(!expanded)}
        accessibilityLabel={`${provider}: ${change.text}`}
        testID={`forge.${entry.id}.head`}
      >
        <AppText variant="footnote" tone="text2" style={styles.label} numberOfLines={2}>
          {change.parts.map((part, index) =>
            typeof part === "string" ? (
              part
            ) : part.href ? (
              <Text
                key={index}
                style={{ color: colors.accentText }}
                accessibilityRole="link"
                onPress={() => {
                  // Provider-supplied: only web links, through the same policy as forge text.
                  const target = linkTarget(part.href!, "provider");
                  if (target) openLink(target, {});
                }}
              >
                {part.text}
              </Text>
            ) : (
              <Text key={index} style={{ fontWeight: "600" }}>
                {part.text}
              </Text>
            ),
          )}
        </AppText>
      </RowHead>
      {expanded ? (
        <View style={styles.details}>
          <Field label="Account">{approvalText(operation.identity.actor.login)}</Field>
          <Field label="Target">
            {`${resourceLabel(operation.identity.target)} ${approvalText(resourceIdentifier(operation.identity.target))}\n${repositoryIdentifier(operation.identity.target.repository)}`}
          </Field>
          {approvalPayloadFields(operation.identity.payload, operation.identity.precondition).map(
            (field, index) => (
              <Field key={index} label={approvalText(field.label)}>
                {field.values.length
                  ? field.values.map((value) => approvalText(value) || "(empty)").join("\n")
                  : "None"}
              </Field>
            ),
          )}
          <Field label="Outcome">{change.description}</Field>
          {operation.detail && change.outcome !== "failed" ? (
            <Field label="Forge detail">{approvalText(operation.detail)}</Field>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function Field({ label, children }: { readonly label: string; readonly children: string }) {
  return (
    <View style={styles.field}>
      <AppText variant="caption" tone="muted">
        {label}
      </AppText>
      <AppText variant="footnote" selectable>
        {children}
      </AppText>
    </View>
  );
}

/**
 * One forge write in a run of turn activity, as a read-only record (desktop
 * ForgeChanges.svelte), in the order it happened like every activity entry.
 * Decisions are made in the composer's input dock; an
 * awaiting write expires locally at its deadline.
 */
export function ForgeChangeEntryRow({ entry }: { readonly entry: ForgeChangeEntry }) {
  const awaiting = entry.change.outcome === "awaiting";
  const deadline = approval(entry).approval.binding.expires_ms;
  const now = useDeadlineNow(awaiting ? [deadline] : []);
  const body = entry.item.body;
  const change: ForgeChange =
    awaiting && deadline <= now && body.kind === "input"
      ? (forgeChange(body, "expired") ?? entry.change)
      : entry.change;
  return <ChangeRow entry={entry} change={change} />;
}

const styles = StyleSheet.create({
  label: { flex: 1 },
  details: { gap: SPACE.xs, paddingLeft: LABEL_INSET, paddingBottom: SPACE.xs },
  field: { gap: 2 },
});
