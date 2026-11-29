import type { ForgeApprovalSubject, ForgeApprovalView } from "@melonsmasher/noli-contracts";
import { approvalText, type ApprovalField } from "@melonsmasher/noli-presentation/forge";
import { useIsFocused, type StaticScreenProps } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { View } from "react-native";

import { StatusGlyph } from "../../../brand/StatusGlyph";
import { useServer, useServerInfo, type UiErrorLike } from "../../../data";
import { NotPairedState } from "../../../screens/NotPairedState";
import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { EmptyState } from "../../../ui/EmptyState";
import { SPACE } from "../../../ui/metrics";
import { Notice } from "../../../ui/Notice";
import { failureOf, type Operated } from "../client";
import { useTasksClient } from "../hooks";
import { approvalFacts, approvalTier, decision, pendingApprovals } from "../model/approvals";
import {
  approvalStatus,
  operationPhrase,
  STALE_CODES,
  staleReason,
  tensed,
} from "../model/wording";
import { subjectParam, type ApprovalParams } from "../routes";
import { ErrorNotice, Panel, PlainText, TasksScroll } from "../ui";

type Step = "review" | "confirm";

/**
 * One forge write's approval (desktop `ForgeApproval`): the exact operation
 * as this phone just read it, then Deny, Approve, or for a destructive write
 * Approve followed by a separate confirmation. The decision carries the
 * operation id and digest of that read; the server checks both again.
 */
export function ApprovalScreen({ route }: StaticScreenProps<ApprovalParams>) {
  const { machine, operation } = route.params;
  const server = useServer(machine);
  const focused = useIsFocused();
  const info = useServerInfo(machine, { enabled: focused && server !== null });
  const subject = useMemo<ForgeApprovalSubject | null>(
    () =>
      subjectParam(route.params.subject) ??
      pendingApprovals(machine, info.info).find(
        (entry) => entry.view.operation.identity.operation_id === operation,
      )?.subject ??
      null,
    [route.params.subject, machine, info.info, operation],
  );
  if (!server) {
    return (
      <TasksScroll centred testID="forgeApproval.screen">
        <NotPairedState
          machine={machine}
          subject="this approval"
          testID="forgeApproval.unavailable"
        />
      </TasksScroll>
    );
  }
  if (!subject) {
    return (
      <TasksScroll centred testID="forgeApproval.screen">
        <EmptyState
          title="Approval not found"
          detail={`${server.label} isn't waiting on this approval. Open it from the approval queue.`}
          testID="forgeApproval.missing"
        />
      </TasksScroll>
    );
  }
  return (
    <ApprovalFlow
      machineId={machine}
      online={server.online}
      label={server.label}
      subject={subject}
      operationId={operation}
    />
  );
}

export function ApprovalFlow({
  machineId,
  online,
  label,
  subject,
  operationId,
}: {
  readonly machineId: string;
  readonly online: boolean;
  readonly label: string;
  readonly subject: ForgeApprovalSubject;
  readonly operationId: string;
}) {
  const client = useTasksClient();
  const focused = useIsFocused();
  /** The view the phone read itself; the only one a decision is made from. */
  const [view, setView] = useState<ForgeApprovalView | null>(null);
  const [step, setStep] = useState<Step>("review");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiErrorLike | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const [unresolved, setUnresolved] = useState(false);
  const [now, setNow] = useState(Date.now);

  const read = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await client.read(machineId, {
        command: "forge.approvals",
        subject,
        request: { op: "read", operation_id: operationId },
      });
      if (result.op !== "approval" || result.data.operation.identity.operation_id !== operationId) {
        throw new Error("The machine answered for another operation.");
      }
      setView(result.data);
      setStale(null);
      // A fresh read starts the decision again: a confirmation never outlives the view it confirmed.
      setStep("review");
      setNow(Date.now());
    } catch (cause) {
      const failure = failureOf(cause);
      if (STALE_CODES[failure.code]) setStale(STALE_CODES[failure.code]!);
      else setError(failure);
    } finally {
      setBusy(false);
    }
  }, [client, machineId, subject, operationId]);

  useEffect(() => {
    // Read on open and whenever the screen is focused again, never from a cache.
    if (!focused || !online) return;
    let current = true;
    void Promise.resolve().then(() => (current ? read() : undefined));
    return () => {
      current = false;
    };
  }, [focused, online, read]);

  useEffect(() => {
    if (!view) return;
    const remaining = view.approval.binding.expires_ms - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(remaining + 1, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [view]);

  /** After a write: read the operation again so the screen shows where it is. */
  const settle = async (outcome: Operated<unknown>) => {
    // Read first: the read clears old errors, and this outcome's refusal must stay visible.
    await read();
    if (outcome.state === "failed") {
      if (STALE_CODES[outcome.error.code]) setStale(STALE_CODES[outcome.error.code]!);
      else setError(outcome.error);
    }
    if (outcome.state === "unresolved") setUnresolved(true);
  };

  const answer = async (approve: boolean, confirmed: boolean) => {
    if (!view || !online || busy) return;
    const chosen = decision(view, approve, confirmed);
    if (!chosen) {
      setStep("confirm");
      return;
    }
    setBusy(true);
    try {
      const outcome = await client.operate(machineId, {
        command: "forge.approvals",
        subject,
        request: { op: "decide", answer: chosen },
      });
      setStep("review");
      await settle(outcome);
    } catch (cause) {
      setError(failureOf(cause));
      setBusy(false);
    }
  };

  const followUp = async (op: "dispatch" | "reconcile") => {
    if (!view || !online || busy) return;
    setBusy(true);
    try {
      const outcome = await client.operate(machineId, {
        command: "forge.approvals",
        subject,
        request:
          op === "dispatch"
            ? { op: "dispatch", operation_id: operationId, authorization: { kind: "approval" } }
            : { op: "reconcile", operation_id: operationId },
      });
      await settle(outcome);
    } catch (cause) {
      setError(failureOf(cause));
      setBusy(false);
    }
  };

  if (!view) {
    return (
      <TasksScroll centred testID="forgeApproval.screen">
        {stale ? (
          <EmptyState
            title="Can't answer this approval"
            detail={stale}
            testID="forgeApproval.stale"
          />
        ) : (
          <EmptyState
            title={online ? "Reading the approval" : `${label} is offline`}
            detail={
              online
                ? "The phone reads the exact operation before you can answer it."
                : `Reconnect ${label} to read and answer this approval. Nothing is queued while it's offline.`
            }
            testID="forgeApproval.loading"
          />
        )}
        <ErrorNotice error={error} testID="forgeApproval.error" />
      </TasksScroll>
    );
  }

  const status = approvalStatus(view, now);
  const phrase = operationPhrase(view.operation.identity.payload, view.operation.identity.target);
  const reason = stale ?? staleReason(view, now);
  const live = reason === null;
  const destructive = approvalTier(view) === "destructive";
  const { facts, expected, changes } = approvalFacts(view);
  const operationState = view.operation.state;
  const approvedUnsent = view.approval.state === "approved" && operationState === "prepared";

  return (
    <TasksScroll
      refreshing={busy}
      onRefresh={online ? () => void read() : undefined}
      testID="forgeApproval.screen"
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
        <AppText
          variant="headline"
          weight="semibold"
          style={{ flex: 1 }}
          testID="forgeApproval.title"
        >
          {status.label}
        </AppText>
        <StatusGlyph kind={status.kind} label={status.label} testID="forgeApproval.status" />
      </View>
      <Panel title="Operation" testID="forgeApproval.facts">
        {facts.map((fact) => (
          <View key={fact.label} style={{ gap: 2 }}>
            <AppText variant="caption" tone="muted">
              {fact.label}
            </AppText>
            <PlainText mono={fact.mono}>{fact.value}</PlainText>
          </View>
        ))}
      </Panel>
      {expected.length ? (
        <Fields title="Expected now" fields={expected} testID="forgeApproval.expected" />
      ) : null}
      <Fields title="Proposed changes" fields={changes} testID="forgeApproval.changes" />
      {view.operation.detail ? (
        <Panel title="Detail">
          <PlainText>{approvalText(view.operation.detail)}</PlainText>
        </Panel>
      ) : null}
      {!online ? (
        <Notice
          tone="warn"
          title={`${label} is offline`}
          detail="Approvals need the machine and Noli Mesh online. Nothing is queued."
          testID="forgeApproval.offline"
        />
      ) : null}
      {reason && view.approval.state === "pending" ? (
        <Notice tone="warn" title="Read-only" detail={reason} testID="forgeApproval.stale" />
      ) : null}
      {unresolved ? (
        <Notice
          tone="warn"
          title="The answer may not have arrived"
          detail="The connection dropped before the machine confirmed. Pull to read the approval again; nothing is resent by itself."
          testID="forgeApproval.unresolved"
        />
      ) : null}
      <ErrorNotice error={error} title="The machine refused" testID="forgeApproval.error" />
      {live && step === "review" ? (
        <View style={{ gap: SPACE.sm }}>
          <Button
            label={destructive ? "Approve…" : "Approve"}
            tone="accent"
            disabled={!online || busy}
            onPress={() => void answer(true, false)}
            testID="forgeApproval.approve"
          />
          <Button
            label="Deny operation"
            disabled={!online || busy}
            onPress={() => void answer(false, false)}
            testID="forgeApproval.deny"
          />
        </View>
      ) : null}
      {live && step === "confirm" ? (
        <Panel title="Confirm a destructive write" testID="forgeApproval.confirm">
          <AppText variant="footnote">
            {`${phrase} can't be undone from Noli. Confirm only if the target above is the one you mean.`}
          </AppText>
          <Button
            label={`Confirm: ${phrase}`}
            tone="accent"
            disabled={!online || busy}
            onPress={() => void answer(true, true)}
            testID="forgeApproval.confirmDestructive"
          />
          <Button
            label="Back"
            disabled={busy}
            onPress={() => setStep("review")}
            testID="forgeApproval.back"
          />
        </Panel>
      ) : null}
      {approvedUnsent ? (
        <Button
          label={tensed(phrase, "base")}
          disabled={!online || busy}
          onPress={() => void followUp("dispatch")}
          testID="forgeApproval.dispatch"
        />
      ) : null}
      {operationState === "unknown" || operationState === "dispatched" ? (
        <View style={{ gap: SPACE.xs }}>
          <AppText variant="footnote" tone="muted">
            Uncertain whether the forge applied it. Reconcile asks the forge; it never sends it
            again.
          </AppText>
          <Button
            label="Reconcile"
            disabled={!online || busy}
            onPress={() => void followUp("reconcile")}
            testID="forgeApproval.reconcile"
          />
        </View>
      ) : null}
    </TasksScroll>
  );
}

function Fields({
  title,
  fields,
  testID,
}: {
  readonly title: string;
  readonly fields: readonly ApprovalField[];
  readonly testID: string;
}) {
  const list = (values: readonly string[]) =>
    values.length ? values.map((value) => approvalText(value) || "(empty)").join("\n") : "None";
  return (
    <Panel title={title} testID={testID}>
      {fields.map((field) => (
        <View key={`${title}:${field.label}`} style={{ gap: 2 }}>
          <AppText variant="caption" tone="muted">
            {approvalText(field.label)}
          </AppText>
          <PlainText>
            {field.before
              ? `Before: ${list(field.before)}\nAfter: ${list(field.values)}`
              : list(field.values)}
          </PlainText>
        </View>
      ))}
    </Panel>
  );
}
