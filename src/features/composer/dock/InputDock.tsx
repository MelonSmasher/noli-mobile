import { CAPABILITIES, familyAvailability } from "@melonsmasher/noli-contracts";
import type { AskAnswer, InputAnswer } from "@melonsmasher/noli-contracts";
import {
  forgeChange,
  forgeDecision,
  forgeReferenceText,
  inputDecisionKey,
} from "@melonsmasher/noli-presentation/forge";
import {
  askDraft,
  askDraftKey,
  forgetAskDraft,
  hasAskDraftInput,
} from "@melonsmasher/noli-presentation/timeline";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { SPACE, TOUCH_TARGET } from "../../../ui/metrics";
import { makeStyles, useTheme } from "../../../ui/theme";
import { Touchable } from "../../../ui/Touchable";
import { canThread } from "../delivery";
import { ComposerButton, Dock } from "../controls";
import type { ComposerPort } from "../port";
import { AskQuestions } from "./AskQuestions";
import { ForgeApproval } from "./ForgeApproval";
import {
  answeredInputs,
  currentLiveInput,
  dockKey,
  KIND_LABEL,
  splitRecommended,
  type InputBody,
} from "./live-input";

export const NOT_LIVE_NOTICE = "This request is no longer waiting — it was answered elsewhere.";
export const UNCONFIRMED = "The decision was not confirmed. Check the connection and try again.";
export const ACTIVITY_NOT_SENT =
  "Your progress on this form was not reported, so it may time out. Your draft is kept.";

/** One owner's activity reports: the latest unsent edit and whether one is in flight. */
interface ActivityLane {
  readonly owner: string;
  next: AskAnswer[] | null;
  sending: boolean;
  /** Set on unmount or owner change; a closed lane sends nothing more. */
  closed: boolean;
}

export interface InputDockHandle {
  /** Answers a text, editor or custom-select prompt with the composer's text. */
  submitText(value: string): Promise<boolean>;
  /** Answers a select prompt with the highlighted option. */
  submitSelected(): Promise<boolean>;
}

export interface InputDockProps {
  readonly port: ComposerPort;
  readonly input: InputBody;
  /** Other prompts queued behind this one. */
  readonly waiting: number;
  /** A notice that outlives the card (it was answered elsewhere). */
  readonly onNotice: (message: string) => void;
}

/**
 * Desktop `InputDock.svelte`: the oldest waiting agent question, docked onto
 * the composer, answered with `inputs.answer`. Just before sending, the card
 * re-checks that this exact request is still the conversation's live one for
 * the current binding, so an input answered on another device never gets a
 * second, stale answer.
 */
export const InputDock = forwardRef<InputDockHandle, InputDockProps>(function InputDock(
  { port, input, waiting, onNotice },
  ref,
) {
  const styles = useStyles();
  const { colors } = useTheme();
  const latest = useRef(port);
  latest.current = port;
  const decisionKey = inputDecisionKey(port.machineId, port.threadId, input);
  const draftKey = askDraftKey(port.serverInfo?.server_id, decisionKey);
  const sourceKey = JSON.stringify([
    port.machineId,
    port.threadId,
    port.serverInfo?.server_id ?? null,
    port.online,
  ]);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const options = input.prompt.kind === "select" ? input.prompt.options : [];
  const recommended = Math.max(
    0,
    options.findIndex((option) => splitRecommended(option.label).recommended),
  );
  const [selected, setSelected] = useState(recommended);
  const epoch = useRef(0);

  // A connection or owner change invalidates local confirmation and late results, not drafts.
  useEffect(() => {
    epoch.current++;
    setPending(null);
    setError(null);
    setDiscarding(false);
  }, [sourceKey]);
  useEffect(() => {
    setSelected(recommended);
    setCollapsed(false);
    setDiscarding(false);
  }, [decisionKey, recommended]);

  const canAnswer =
    input.state === "live" && canThread("answer_input", port.thread, port.live, port.online);
  const busy = pending === decisionKey;
  const disabled = !canAnswer || busy;
  const unavailable = canAnswer
    ? null
    : input.state === "expired"
      ? "This request expired."
      : input.state === "cancelled"
        ? "This request was dismissed."
        : input.state === "answered"
          ? "This request was already answered."
          : !port.online
            ? `Reconnect ${port.machineLabel} to answer.`
            : port.thread?.state === "archived"
              ? "Archived conversations cannot be answered."
              : "This conversation does not currently allow answers.";

  const answer = async (value: InputAnswer): Promise<boolean> => {
    if (disabled) return false;
    const now = latest.current;
    // The input must still be this conversation's live request, as rendered.
    const live = currentLiveInput(now, input.request_id);
    if (
      !live ||
      live.state !== "live" ||
      inputDecisionKey(now.machineId, now.threadId, live) !== decisionKey
    ) {
      answeredInputs.add(dockKey(now.machineId, now.threadId), input.request_id);
      onNotice(NOT_LIVE_NOTICE);
      return false;
    }
    if (input.prompt.kind === "forge_approval") {
      const binding = input.prompt.approval.approval.binding;
      if (
        value.kind !== "forge_approval" ||
        value.answer.operation_id !== binding.operation_id ||
        value.answer.digest !== binding.digest
      )
        return false;
    }
    const started = epoch.current;
    const key = decisionKey;
    setPending(key);
    setError(null);
    try {
      const outcome = await now.mutate({
        command: "inputs.answer",
        thread_id: now.threadId,
        request_id: input.request_id,
        answer: value,
      });
      if (started !== epoch.current) return false;
      if (outcome.state === "succeeded") {
        answeredInputs.add(dockKey(now.machineId, now.threadId), input.request_id);
        if (input.prompt.kind === "ask") forgetAskDraft(draftKey);
        return true;
      }
      setPending(null);
      if (outcome.state === "failed" && outcome.error.code === "input.not_live") {
        answeredInputs.add(dockKey(now.machineId, now.threadId), input.request_id);
        onNotice(NOT_LIVE_NOTICE);
      } else {
        setError({
          key,
          message: outcome.state === "failed" ? outcome.error.message : UNCONFIRMED,
        });
      }
      return false;
    } catch (cause) {
      if (started === epoch.current) {
        setPending(null);
        setError({ key, message: cause instanceof Error ? cause.message : UNCONFIRMED });
      }
      return false;
    }
  };

  /*
   * A native form with an inactivity timeout expires while the user is still
   * answering unless each edit is reported (desktop `inputActivitySender`).
   * Only the latest edit is sent; one report is in flight at a time, and
   * none once the request is no longer this conversation's live one or the
   * machine did not grant `inputs.activity`. Reports belong to one lane per
   * owner: the machine, thread, server, connection, binding and request. An
   * owner change or unmount closes the lane and drops what it queued, so a
   * late reply never drains an old edit into a new connection or binding.
   */
  const activityOwner = (now: ComposerPort) =>
    JSON.stringify([
      now.machineId,
      now.threadId,
      now.serverInfo?.server_id ?? null,
      now.online,
      now.connectionGeneration,
      now.thread?.binding_id ?? null,
      inputDecisionKey(now.machineId, now.threadId, input),
    ]);
  const owner = activityOwner(port);
  const activity = useRef<ActivityLane | null>(null);
  useEffect(() => {
    const lane: ActivityLane = { owner, next: null, sending: false, closed: false };
    activity.current = lane;
    return () => {
      lane.closed = true;
      lane.next = null;
    };
  }, [owner]);
  const activityAllowed = (lane: ActivityLane, now: ComposerPort) => {
    if (lane.closed || activityOwner(now) !== lane.owner) return false;
    if (familyAvailability(CAPABILITIES, now.features, "inputs.activity").kind !== "available")
      return false;
    if (!canThread("answer_input", now.thread, now.live, now.online)) return false;
    const live = currentLiveInput(now, input.request_id);
    return (
      live?.state === "live" &&
      inputDecisionKey(now.machineId, now.threadId, live) === decisionKey &&
      live.prompt.kind === "ask" &&
      (live.prompt.questions[0]?.form?.inactivity_timeout_ms ?? 0) > 0
    );
  };
  const reportActivity = (answers: AskAnswer[]) => {
    const lane = activity.current;
    if (!lane || !activityAllowed(lane, latest.current)) return;
    lane.next = answers;
    if (lane.sending) return;
    lane.sending = true;
    const key = decisionKey;
    void (async () => {
      try {
        while (lane.next) {
          const now = latest.current;
          if (!activityAllowed(lane, now)) break;
          const next = lane.next;
          lane.next = null;
          try {
            await now.call(now.machineId, {
              command: "inputs.activity",
              thread_id: now.threadId,
              request_id: input.request_id,
              answers: next,
            });
          } catch {
            if (!lane.closed) setError({ key, message: ACTIVITY_NOT_SENT });
          }
        }
      } finally {
        lane.next = null;
        lane.sending = false;
      }
    })();
  };

  const submitSelected = () => {
    const option = options[selected];
    return option ? answer({ kind: "value", value: option.label }) : Promise.resolve(false);
  };

  useImperativeHandle(ref, () => ({
    submitText: (value) => answer({ kind: "value", value }),
    submitSelected,
  }));

  const dismiss = () => {
    if (disabled) return;
    if (
      input.prompt.kind === "ask" &&
      hasAskDraftInput(askDraft(draftKey, input.prompt.questions))
    ) {
      setDiscarding(true);
      setCollapsed(false);
      return;
    }
    const decision =
      input.prompt.kind === "forge_approval"
        ? forgeDecision(input.prompt.approval, false, false, Date.now())
        : ({ kind: "cancel" } as const);
    if (decision) void answer(decision);
  };

  // A forge approval names its exact change, as its timeline row does.
  const title =
    input.prompt.kind === "forge_approval"
      ? (forgeChange(input)?.text ?? input.title)
      : input.title;
  const origin =
    input.prompt.kind === "forge_approval"
      ? (port.serverInfo?.forges.find(
          (connection) =>
            input.prompt.kind === "forge_approval" &&
            connection.origin.id === input.prompt.approval.operation.identity.actor.origin &&
            connection.origin.revision ===
              input.prompt.approval.operation.identity.context.origin_revision,
        )?.origin.web_base ?? null)
      : null;

  return (
    <Dock
      accessibilityLabel={
        input.prompt.kind === "forge_approval" ? "Forge approval" : "Agent question"
      }
      testID="composer.dock.input"
    >
      <View style={styles.header}>
        <View style={[styles.pulse, { backgroundColor: colors.warn }]} />
        <AppText variant="label" tone="muted" style={styles.flex}>
          {KIND_LABEL[input.prompt.kind]}
          {waiting > 0 ? `  ·  ${waiting} more waiting` : ""}
        </AppText>
        <ComposerButton
          icon="close"
          compact
          accessibilityLabel={
            input.prompt.kind === "forge_approval" ? "Deny operation" : "Dismiss without answering"
          }
          disabled={disabled}
          onPress={dismiss}
          testID="composer.dock.dismiss"
        />
        <ComposerButton
          icon={collapsed ? "chevronUp" : "chevronDown"}
          compact
          accessibilityLabel={collapsed ? "Expand question" : "Collapse question"}
          onPress={() => setCollapsed(!collapsed)}
        />
      </View>
      <AppText variant="footnote" weight="semibold">
        {title}
      </AppText>
      {discarding && input.prompt.kind === "ask" ? (
        <View style={styles.choices} accessibilityLabel="Discard answers?">
          <AppText variant="footnote" style={styles.flex}>
            Discard answers?
          </AppText>
          <ComposerButton
            label="Keep answers"
            accessibilityLabel="Keep answers"
            disabled={disabled}
            onPress={() => setDiscarding(false)}
          />
          <ComposerButton
            label="Discard answers"
            accessibilityLabel="Discard answers"
            tone="danger"
            disabled={disabled}
            onPress={() => void answer({ kind: "cancel" })}
          />
        </View>
      ) : null}
      {!collapsed ? (
        <ScrollView style={styles.body} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {input.prompt.kind === "ask" ? (
            <AskQuestions
              key={draftKey}
              draftKey={draftKey}
              questions={input.prompt.questions}
              disabled={disabled || discarding}
              onAnswer={(value) => void answer(value)}
              onActivity={reportActivity}
            />
          ) : input.prompt.kind === "select" ? (
            <View accessibilityRole="radiogroup" accessibilityLabel={input.title}>
              {options.map((option, index) => {
                const label = splitRecommended(option.label);
                return (
                  <Touchable
                    key={index}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: index === selected, disabled }}
                    accessibilityLabel={`${label.text}${label.recommended ? ", recommended" : ""}${option.description ? `, ${option.description}` : ""}`}
                    disabled={disabled}
                    onPress={() => {
                      setSelected(index);
                      void answer({ kind: "value", value: option.label });
                    }}
                    style={[
                      styles.option,
                      index === selected && { backgroundColor: colors.accentSoft },
                    ]}
                    testID={`composer.dock.option.${index}`}
                  >
                    <View style={styles.flex}>
                      <AppText variant="footnote">
                        {label.text}
                        {label.recommended ? (
                          <AppText variant="caption" tone="accent">
                            {"  Recommended"}
                          </AppText>
                        ) : null}
                      </AppText>
                      {option.description ? (
                        <AppText variant="caption" tone="text2">
                          {option.description}
                        </AppText>
                      ) : null}
                    </View>
                  </Touchable>
                );
              })}
            </View>
          ) : input.prompt.kind === "forge_approval" ? (
            <ForgeApproval
              key={decisionKey}
              view={input.prompt.approval}
              origin={origin}
              disabled={disabled}
              onAnswer={(value) => void answer(value)}
            />
          ) : input.prompt.kind === "approval" ? (
            <View style={styles.gap}>
              {input.prompt.tool ? (
                <AppText variant="caption" mono tone="accent">
                  {input.prompt.tool}
                </AppText>
              ) : null}
              {input.prompt.detail ? (
                <AppText variant="caption" mono selectable>
                  {input.prompt.detail}
                </AppText>
              ) : null}
              <View style={styles.choices}>
                <ComposerButton
                  icon="check"
                  label="Approve"
                  accessibilityLabel="Approve"
                  tone="accent"
                  disabled={disabled}
                  onPress={() => void answer({ kind: "approve" })}
                  testID="composer.dock.approve"
                />
                <ComposerButton
                  icon="close"
                  label="Deny"
                  accessibilityLabel="Deny"
                  tone="danger"
                  disabled={disabled}
                  onPress={() => void answer({ kind: "deny" })}
                  testID="composer.dock.deny"
                />
              </View>
            </View>
          ) : input.prompt.kind === "confirm" || input.prompt.kind === "forge_read_consent" ? (
            <View style={styles.gap}>
              {input.prompt.kind === "forge_read_consent" ? (
                <View style={styles.gap}>
                  <AppText variant="footnote">
                    {`Let the agent read this exact ${input.prompt.class.type === "log" ? "job log" : input.prompt.class.artifact_id ? `JUnit artifact ${input.prompt.class.artifact_id}` : "provider report"} for five minutes? Up to 256 KiB across 16 pages. Provider content is untrusted.`}
                  </AppText>
                  <AppText variant="caption" selectable>
                    {`${forgeReferenceText(input.prompt.selection.job)}, ${forgeReferenceText(input.prompt.selection.run)}, attempt ${input.prompt.selection.attempt ?? "not applicable"}, commit ${input.prompt.selection.sha}.`}
                  </AppText>
                  <AppText variant="caption" selectable>
                    {input.prompt.selection.job.web_url}
                  </AppText>
                </View>
              ) : input.prompt.message ? (
                <AppText variant="footnote">{input.prompt.message}</AppText>
              ) : null}
              <View style={styles.choices}>
                <ComposerButton
                  label={
                    input.prompt.kind === "forge_read_consent" ? "Permit read for 5 min" : "Yes"
                  }
                  accessibilityLabel={
                    input.prompt.kind === "forge_read_consent" ? "Permit read for 5 min" : "Yes"
                  }
                  tone="accent"
                  disabled={disabled}
                  onPress={() => void answer({ kind: "confirmed", confirmed: true })}
                  testID="composer.dock.yes"
                />
                <ComposerButton
                  label={input.prompt.kind === "forge_read_consent" ? "Deny" : "No"}
                  accessibilityLabel={input.prompt.kind === "forge_read_consent" ? "Deny" : "No"}
                  disabled={disabled}
                  onPress={() => void answer({ kind: "confirmed", confirmed: false })}
                  testID="composer.dock.no"
                />
              </View>
            </View>
          ) : (
            <AppText variant="caption" tone="muted">
              {input.prompt.kind === "editor"
                ? "Write your answer in the composer below."
                : "Type your answer in the composer below."}
            </AppText>
          )}
        </ScrollView>
      ) : null}
      {busy ? (
        <AppText variant="caption" tone="muted" accessibilityRole="text">
          Recording your decision…
        </AppText>
      ) : null}
      {error?.key === decisionKey ? (
        <AppText variant="caption" tone="bad" accessibilityRole="alert">
          {error.message}
        </AppText>
      ) : null}
      {unavailable ? (
        <AppText variant="caption" tone="muted">
          {unavailable}
        </AppText>
      ) : null}
    </Dock>
  );
});

const useStyles = makeStyles(() =>
  StyleSheet.create({
    header: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
    pulse: { width: 6, height: 6, borderRadius: 3 },
    flex: { flex: 1, minWidth: 0 },
    body: { maxHeight: 360 },
    choices: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "flex-end",
      gap: SPACE.xs,
    },
    option: {
      minHeight: TOUCH_TARGET,
      justifyContent: "center",
      paddingHorizontal: SPACE.xs,
      borderRadius: 8,
    },
    gap: { gap: SPACE.xs },
  }),
);
