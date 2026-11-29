import type { ForgeApprovalView, InputState, TimelineBody } from "@melonsmasher/noli-contracts";
import {
  approvalExpectedFields,
  approvalOperationLabel,
  approvalPayloadFields,
  approvalStateLabel,
  approvalText,
  approvalTierLabel,
  forgeOutcome,
  repositoryIdentifier,
  resourceIdentifier,
  resourceLabel,
  type ApprovalField,
} from "@melonsmasher/noli-presentation/forge";
import { FORGE_STATUS, inputStatus } from "@melonsmasher/noli-presentation/timeline";
import { StyleSheet, View } from "react-native";

import { NoliIcon, type IconName } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { useTheme } from "../../../ui/theme";
import { MONO } from "../../../ui/typography";
import {
  ActivityIcon,
  Caret,
  Chip,
  DisclosureHead,
  LABEL_INSET,
  RowHead,
  type RowStatus,
} from "../parts";
import { useDisclosure } from "../state/timeline-state";
import { splitRecommended } from "./format";

export type InputBody = Extract<TimelineBody, { kind: "input" }>;

/** What the trailing glyph says for each request state (desktop InputCard `STATE`). */
const STATE: Record<InputState, string> = {
  live: "Waiting for your answer",
  answered: "Answered",
  cancelled: "Dismissed without an answer",
  expired: "Expired without an answer",
};

/** The icon names the kind of request; its state is the trailing glyph's alone. */
function requestIcon(body: InputBody): IconName {
  return body.prompt.kind === "forge_approval"
    ? body.prompt.approval.operation.identity.target.repository.provider
    : body.prompt.kind === "approval"
      ? "shield"
      : "chat";
}

/** The request's one status: a forge write's own outcome, otherwise the request's state. */
export function inputRowStatus(body: InputBody): RowStatus {
  return body.prompt.kind === "forge_approval"
    ? {
        kind: FORGE_STATUS[forgeOutcome(body, body.prompt.approval)],
        label: body.state === "expired" ? "Expired" : approvalStateLabel(body.prompt.approval),
      }
    : { kind: inputStatus(body.state), label: STATE[body.state] };
}

/** The one-line answer a history card shows, or null while unanswered (and for a forge write). */
export function inputAnswer(body: InputBody): string | null {
  if (body.prompt.kind === "forge_approval" || body.answer == null) return null;
  if (body.answer === "") return "(empty)";
  return body.prompt.kind === "ask" ? body.answer : splitRecommended(body.answer).text;
}

function Fields({ fields }: { readonly fields: readonly ApprovalField[] }) {
  return fields.map((field, index) => (
    <View key={index} style={styles.field}>
      <AppText variant="caption" tone="muted">
        {approvalText(field.label)}
      </AppText>
      {field.before ? (
        <AppText variant="footnote" tone="text2" selectable>
          {`Before: ${field.before.length ? field.before.map((value) => approvalText(value) || "(empty)").join(", ") : "None"}`}
        </AppText>
      ) : null}
      <AppText variant="footnote" selectable>
        {`${field.before ? "After: " : ""}${field.values.length ? field.values.map((value) => approvalText(value) || "(empty)").join(", ") : "None"}`}
      </AppText>
    </View>
  ));
}

/**
 * A forge write's approval as recorded (desktop ForgeApproval.svelte without
 * its decision controls): operation, tier, acting account, target, proposed
 * fields, decision and the receipt (operation id, digest). Decisions are made
 * in the composer's input dock, never from history.
 */
function ForgeApprovalRecord({
  view,
  requestId,
}: {
  readonly view: ForgeApprovalView;
  readonly requestId: string;
}) {
  const { colors } = useTheme();
  const [receiptOpen, setReceiptOpen] = useDisclosure(`receipt:${requestId}`);
  const identity = view.operation.identity;
  const binding = view.approval.binding;
  const danger = binding.tier === "destructive" || binding.tier === "highest";
  const principal = binding.owner.principal;
  const requester = principal.kind === "native" ? (principal.requester ?? null) : undefined;
  const receipt: [string, string][] = [
    ["Operation ID", binding.operation_id],
    ["User ID", approvalText(identity.actor.user_id)],
    ["Account ID", identity.actor.account],
    ["Origin ID", identity.actor.origin],
    ["Origin revision", String(identity.context.origin_revision)],
    ...(view.operation.detail
      ? ([["Operation detail", approvalText(view.operation.detail)]] as [string, string][])
      : []),
    ["Approval digest", binding.digest],
    ["Expires", new Date(binding.expires_ms).toLocaleString()],
    ...(view.approval.receipt
      ? ([["Decision recorded", new Date(view.approval.receipt.decided_ms).toLocaleString()]] as [
          string,
          string,
        ][])
      : []),
    ...(view.approval.receipt?.policy === "yolo"
      ? ([["Decided by", "Yolo approval mode"]] as [string, string][])
      : []),
    ...(view.approval.authorization?.kind === "grant"
      ? ([["Grant used", view.approval.authorization.grant_id]] as [string, string][])
      : []),
  ];
  return (
    <View style={styles.forge} testID={`forge-approval.${binding.operation_id}`}>
      <View style={styles.operation}>
        <AppText variant="footnote" weight="semibold" style={styles.flex}>
          {approvalOperationLabel(identity.payload)}
        </AppText>
        <Chip label={approvalTierLabel[binding.tier]} tone={danger ? "bad" : "neutral"} />
      </View>
      <Fields
        fields={[
          { label: "Acting account", values: [identity.actor.login] },
          ...(requester !== undefined
            ? [
                {
                  label: "Requested by",
                  values: [requester ? `Subagent ${requester}` : "Main agent"],
                },
              ]
            : []),
          {
            label: "Target",
            values: [
              `${resourceLabel(identity.target)} ${resourceIdentifier(identity.target)}`,
              repositoryIdentifier(identity.target.repository),
              identity.target.web_url,
            ],
          },
          ...approvalExpectedFields(identity.precondition),
        ]}
      />
      <Fields fields={approvalPayloadFields(identity.payload, identity.precondition)} />
      <AppText variant="footnote" weight="semibold" tone="text2" accessibilityRole="text">
        {approvalStateLabel(view)}
      </AppText>
      <DisclosureHead
        open={receiptOpen}
        onToggle={() => setReceiptOpen(!receiptOpen)}
        accessibilityLabel="Approval details"
        style={styles.receiptHead}
      >
        <AppText variant="caption" tone="muted">
          Approval details
        </AppText>
        <Caret open={receiptOpen} />
      </DisclosureHead>
      {receiptOpen ? (
        <View style={[styles.receipt, { borderColor: colors.border }]}>
          {receipt.map(([label, value]) => (
            <View key={label} style={styles.field}>
              <AppText variant="caption" tone="muted">
                {label}
              </AppText>
              <AppText variant="caption" selectable style={{ fontFamily: MONO.fontFamily }}>
                {value}
              </AppText>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/**
 * A request for input as it appears in history (desktop InputCard.svelte),
 * for all seven `InputPrompt` kinds: question → answer, or its state. Live
 * answering happens in the composer's input dock, which
 * re-checks liveness and binding before sending; this card never answers.
 */
export function InputCard({ body }: { readonly body: InputBody }) {
  const { colors } = useTheme();
  const [open, setOpen] = useDisclosure(`input:${body.request_id}`);
  const status = inputRowStatus(body);
  const options = body.prompt.kind === "select" ? body.prompt.options : [];
  const answer = inputAnswer(body);
  const custom =
    body.prompt.kind === "select" &&
    body.answer != null &&
    !options.some((option) => option.label === body.answer);
  const expandable =
    body.prompt.kind === "forge_approval" ||
    body.prompt.kind === "ask" ||
    options.length > 0 ||
    (body.prompt.kind === "approval" && !!body.prompt.detail) ||
    (body.prompt.kind === "confirm" && !!body.prompt.message);
  return (
    <View testID={`input.${body.request_id}`}>
      <RowHead
        icon={<ActivityIcon name={requestIcon(body)} />}
        status={status}
        open={open}
        onToggle={() => setOpen(!open)}
        caret={expandable}
        disabled={!expandable}
        accessibilityLabel={`${body.title ? `${body.title}. ` : ""}${answer != null ? `Answer: ${answer}` : ""}`.trim()}
        testID={`input.${body.request_id}.head`}
      >
        {body.title ? (
          <AppText variant="footnote" tone="text2" numberOfLines={2} style={styles.question}>
            {body.title}
          </AppText>
        ) : null}
        {answer != null ? (
          <>
            <AppText variant="footnote" tone="muted" aria-hidden>
              →
            </AppText>
            <AppText
              variant="footnote"
              weight="medium"
              numberOfLines={2}
              style={[styles.flex, custom && styles.custom]}
            >
              {answer}
            </AppText>
          </>
        ) : null}
      </RowHead>
      {body.prompt.kind === "forge_approval" ? (
        <AppText variant="caption" tone="muted" style={styles.actor}>
          {approvalText(body.prompt.approval.operation.identity.actor.login)}
        </AppText>
      ) : null}
      {open ? (
        <View style={styles.details}>
          {body.prompt.kind === "ask" ? (
            <>
              {body.answer != null ? (
                <AppText variant="footnote" selectable>
                  {body.answer === "" ? "(empty)" : body.answer}
                </AppText>
              ) : null}
              {body.prompt.questions.map((question, index, all) => (
                <View key={question.id} style={styles.ask}>
                  <AppText variant="footnote" weight="semibold">
                    {`${index + 1} / ${all.length}  ${question.header ? `${question.header} · ` : ""}${question.question}`}
                  </AppText>
                  <AppText variant="caption" tone="muted">
                    {question.multi ? "Any or none" : "One answer required"}
                  </AppText>
                  {question.options.map((option, optionIndex) => {
                    const label = splitRecommended(option.label);
                    return (
                      <View key={optionIndex} style={styles.option}>
                        <AppText variant="footnote">
                          {label.text}
                          {question.recommended === optionIndex || label.recommended
                            ? "  · Recommended"
                            : ""}
                        </AppText>
                        {option.description ? (
                          <AppText variant="caption" tone="muted">
                            {option.description}
                          </AppText>
                        ) : null}
                        {option.preview ? (
                          <AppText variant="caption" style={{ fontFamily: MONO.fontFamily }}>
                            {option.preview}
                          </AppText>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ))}
            </>
          ) : body.prompt.kind === "select" ? (
            <>
              {options.map((option, index) => {
                const label = splitRecommended(option.label);
                const chosen = body.answer === option.label;
                return (
                  <View key={index} style={styles.choice} accessibilityState={{ selected: chosen }}>
                    <View style={styles.mark}>
                      {chosen ? <NoliIcon name="check" size={12} color={colors.ok} /> : null}
                    </View>
                    <View style={styles.flex}>
                      <AppText variant="footnote" weight={chosen ? "semibold" : "regular"}>
                        {label.text}
                        {label.recommended ? "  · Recommended" : ""}
                      </AppText>
                      {option.description ? (
                        <AppText variant="caption" tone="muted">
                          {option.description}
                        </AppText>
                      ) : null}
                    </View>
                  </View>
                );
              })}
              {custom ? (
                <View style={styles.choice} accessibilityState={{ selected: true }}>
                  <View style={styles.mark}>
                    <NoliIcon name="check" size={12} color={colors.ok} />
                  </View>
                  <View style={styles.flex}>
                    <AppText variant="footnote" weight="semibold">
                      Your answer
                    </AppText>
                    <AppText variant="caption" tone="muted">
                      {body.answer!}
                    </AppText>
                  </View>
                </View>
              ) : null}
            </>
          ) : body.prompt.kind === "forge_approval" ? (
            <ForgeApprovalRecord view={body.prompt.approval} requestId={body.request_id} />
          ) : body.prompt.kind === "approval" ? (
            <AppText variant="caption" selectable style={{ fontFamily: MONO.fontFamily }}>
              {body.prompt.detail}
            </AppText>
          ) : body.prompt.kind === "confirm" ? (
            <AppText variant="footnote" selectable>
              {body.prompt.message}
            </AppText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  question: { flexShrink: 1 },
  custom: { fontStyle: "italic" },
  actor: { paddingLeft: LABEL_INSET },
  details: {
    gap: SPACE.sm,
    paddingLeft: LABEL_INSET,
    paddingRight: SPACE.xs,
    paddingBottom: SPACE.sm,
  },
  ask: { gap: SPACE.xxs },
  option: { paddingLeft: SPACE.sm, gap: 2 },
  choice: { flexDirection: "row", gap: SPACE.xs },
  mark: { width: 14, paddingTop: 3 },
  forge: { gap: SPACE.sm },
  operation: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
  field: { gap: 2 },
  receiptHead: { paddingHorizontal: 0, alignSelf: "flex-start", minHeight: 28 },
  receipt: { gap: SPACE.xs, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: SPACE.xs },
});
