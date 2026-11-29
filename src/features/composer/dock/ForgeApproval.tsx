import type { ForgeApprovalView, InputAnswer } from "@melonsmasher/noli-contracts";
import {
  approvalExpectedFields,
  approvalOperationLabel,
  approvalPayloadFields,
  approvalStateLabel,
  approvalText,
  approvalTierLabel,
  approvalUnavailable,
  forgeDecision,
  repositoryIdentifier,
  resourceIdentifier,
  resourceLabel,
  type ApprovalField,
} from "@melonsmasher/noli-presentation/forge";
import { useEffect, useState } from "react";
import { StyleSheet, Switch, View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { makeStyles, useTheme } from "../../../ui/theme";
import { Touchable } from "../../../ui/Touchable";
import { ComposerButton } from "../controls";

function Field({ label, children }: { readonly label: string; readonly children: string }) {
  const styles = useStyles();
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

function Values({ field }: { readonly field: ApprovalField }) {
  const list = (values: readonly string[]) =>
    values.length ? values.map((value) => approvalText(value) || "(empty)").join("\n") : "None";
  return (
    <Field label={approvalText(field.label)}>
      {field.before
        ? `Before: ${list(field.before)}\nAfter: ${list(field.values)}`
        : list(field.values)}
    </Field>
  );
}

/**
 * Desktop `ForgeApproval.svelte`: the exact digest-bound operation (acting
 * account, target, expected state, proposed changes) and its decision. A
 * destructive operation needs the confirmation switch; the server revalidates
 * every answer.
 */
export function ForgeApproval({
  view,
  origin,
  disabled,
  onAnswer,
}: {
  readonly view: ForgeApprovalView;
  /** The forge's web base for the acting account, when the server publishes it. */
  readonly origin: string | null;
  readonly disabled: boolean;
  readonly onAnswer: (answer: InputAnswer) => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const identity = view.operation.identity;
  const binding = view.approval.binding;
  // InputDock keys this card by operation and digest, so confirmation starts unchecked per approval.
  const [confirmed, setConfirmed] = useState(false);
  const [details, setDetails] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const remaining = binding.expires_ms - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(remaining + 1, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [binding.expires_ms, now]);
  const unavailable = approvalUnavailable(view, now);
  const requester =
    binding.owner.principal.kind === "native"
      ? (binding.owner.principal.requester ?? null)
      : undefined;
  const dangerous = binding.tier === "destructive" || binding.tier === "highest";
  const decide = (approve: boolean) => {
    const answer = forgeDecision(view, approve, confirmed, Date.now());
    if (answer) onAnswer(answer);
  };
  return (
    <View style={styles.approval}>
      <View style={styles.operation}>
        <AppText variant="footnote" weight="semibold" style={styles.flex}>
          {approvalOperationLabel(identity.payload)}
        </AppText>
        <AppText variant="caption" tone={dangerous ? "bad" : "muted"}>
          {approvalTierLabel[binding.tier]}
        </AppText>
      </View>
      <Field label="Acting account">{approvalText(identity.actor.login)}</Field>
      {requester !== undefined ? (
        <Field label="Requested by">
          {requester ? `Subagent ${approvalText(requester)}` : "Main agent"}
        </Field>
      ) : null}
      <Field label="Origin">{approvalText(origin ?? "Origin unavailable")}</Field>
      <Field label="Target">
        {`${resourceLabel(identity.target)} ${approvalText(resourceIdentifier(identity.target))}\n${repositoryIdentifier(identity.target.repository)}\n${approvalText(identity.target.web_url)}`}
      </Field>
      {approvalExpectedFields(identity.precondition).map((field) => (
        <Values key={`expected:${field.label}`} field={field} />
      ))}
      <AppText variant="caption" tone="muted" accessibilityRole="header">
        Proposed changes
      </AppText>
      {approvalPayloadFields(identity.payload, identity.precondition).map((field) => (
        <Values key={`payload:${field.label}`} field={field} />
      ))}
      {unavailable ? (
        <AppText variant="footnote" tone="muted" accessibilityRole="text">
          {unavailable}
        </AppText>
      ) : (
        <>
          {binding.tier === "destructive" ? (
            <View style={styles.confirm}>
              <Switch
                value={confirmed}
                onValueChange={setConfirmed}
                disabled={disabled}
                accessibilityLabel="I confirm this destructive operation on the target shown above."
                trackColor={{ true: colors.bad, false: colors.border }}
              />
              <AppText variant="footnote" style={styles.flex}>
                I confirm this destructive operation on the target shown above.
              </AppText>
            </View>
          ) : null}
          <View style={styles.choices}>
            <ComposerButton
              label="Deny"
              accessibilityLabel="Deny operation"
              disabled={disabled}
              onPress={() => decide(false)}
            />
            <ComposerButton
              label={binding.tier === "destructive" ? "Confirm and approve" : "Approve once"}
              accessibilityLabel={
                binding.tier === "destructive" ? "Confirm and approve" : "Approve once"
              }
              tone={dangerous ? "danger" : "accent"}
              disabled={disabled || (binding.tier === "destructive" && !confirmed)}
              onPress={() => decide(true)}
              testID="composer.dock.forge.approve"
            />
          </View>
        </>
      )}
      {!unavailable && view.approval.receipt ? (
        <AppText variant="footnote" tone="muted">
          {approvalStateLabel(view)}
        </AppText>
      ) : null}
      <Touchable
        accessibilityRole="button"
        accessibilityState={{ expanded: details }}
        accessibilityLabel="Approval details"
        onPress={() => setDetails(!details)}
        style={styles.details}
      >
        <AppText variant="caption" tone="accent">
          Approval details
        </AppText>
      </Touchable>
      {details ? (
        <View style={styles.receipt}>
          <Field label="Operation ID">{binding.operation_id}</Field>
          <Field label="User ID">{approvalText(identity.actor.user_id)}</Field>
          <Field label="Account ID">{identity.actor.account}</Field>
          <Field label="Origin ID">{identity.actor.origin}</Field>
          <Field label="Origin revision">{String(identity.context.origin_revision)}</Field>
          {view.operation.detail ? (
            <Field label="Operation detail">{approvalText(view.operation.detail)}</Field>
          ) : null}
          <Field label="Approval digest">{binding.digest}</Field>
          <Field label="Expires">{new Date(binding.expires_ms).toLocaleString()}</Field>
          {view.approval.receipt ? (
            <Field label="Decision recorded">
              {new Date(view.approval.receipt.decided_ms).toLocaleString()}
            </Field>
          ) : null}
          {view.approval.receipt?.policy === "yolo" ? (
            <Field label="Decided by">Yolo approval mode</Field>
          ) : null}
          {view.approval.authorization?.kind === "grant" ? (
            <Field label="Grant used">{view.approval.authorization.grant_id}</Field>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles(() =>
  StyleSheet.create({
    approval: { gap: SPACE.xs },
    operation: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
    field: { gap: 1 },
    confirm: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
    choices: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE.xs },
    details: { minHeight: 44, justifyContent: "center" },
    receipt: { gap: SPACE.xxs },
    flex: { flex: 1 },
  }),
);
