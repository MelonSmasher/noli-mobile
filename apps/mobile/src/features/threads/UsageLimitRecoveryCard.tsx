import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@noli/client-runtime/state/runtime";
import { errorDisplayMessage } from "@noli/client-runtime/errors";
import { AsyncResult } from "effect/reactivity";
import type { EnvironmentThreadShell } from "@noli/client-runtime/state/shell";
import { limitRecoveryOwnsSnooze } from "@noli/client-runtime/state/thread-execution";
import type { EnvironmentId, ServerProvider } from "@noli/contracts";
import { useGT, useMessages } from "gt-react-native";
import { m } from "../../i18n/messages";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { useDeadlinePassed } from "../../lib/clock";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  fallbackTargetLabel,
  limitResetDescription,
  rolloverDescription,
  standingRollover,
} from "./turn-rows";

export function UsageLimitRecoveryCard({
  thread,
  environmentId,
  providers = [],
  canOperate = false,
}: {
  thread: EnvironmentThreadShell;
  environmentId: EnvironmentId;
  /** Names the account or model a rollover continues on. */
  providers?: ReadonlyArray<ServerProvider>;
  /** The session may take a rollover's offer. */
  canOperate?: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata);
  const acceptRollover = useAtomCommand(threadEnvironment.acceptRollover, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resetAt = thread.runtime?.usageLimitResetAt ?? null;
  const canSchedule =
    thread.settledOverride !== "settled" &&
    resetAt !== null &&
    Date.parse(resetAt) > Date.parse(thread.latestRun?.completedAt ?? thread.updatedAt);
  const resetPassed = useDeadlinePassed(resetAt === null ? null : Date.parse(resetAt));
  const runId = thread.latestRun?.runId;
  const recovery = thread.limitRecovery;
  const scheduled =
    recovery?.runId === runId && recovery?.resetAt === resetAt && recovery?.autoResume;
  const displayAt =
    canSchedule &&
    scheduled &&
    resetAt &&
    thread.snoozedUntil &&
    Date.parse(thread.snoozedUntil) > Date.parse(resetAt)
      ? thread.snoozedUntil
      : resetAt;
  const displayPassed = useDeadlinePassed(displayAt === null ? null : Date.parse(displayAt));
  // ChatGPT plan sharing and its notices are not carried: Noli removed them.
  if (
    thread.runtime?.status !== "failed" ||
    thread.runtime.lastErrorClass !== "usage_limit" ||
    !runId
  )
    return null;
  const resumes = canSchedule && scheduled;
  const resumesUpcoming = resumes && !displayPassed;
  const shownAt = resumesUpcoming ? displayAt : resetAt;
  const formatDate = (at: string) =>
    new Date(at).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  const resetDate = shownAt ? formatDate(shownAt) : null;
  const rollover = standingRollover(thread);
  const rolloverTarget = rollover === null ? null : fallbackTargetLabel(rollover, providers);
  // As the desktop's banner: the offer is taken only while nothing else waits on the user.
  const offered =
    rollover?.status === "offered" &&
    rolloverTarget !== null &&
    canOperate &&
    thread.archivedAt === null &&
    thread.settledOverride !== "settled" &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput;
  const snoozed =
    limitRecoveryOwnsSnooze({
      runId,
      resetAt,
      recovery,
      snoozedUntil: thread.snoozedUntil,
    }) && !resetPassed;
  async function continueElsewhere() {
    if (!runId) return;
    setContinuing(true);
    setError(null);
    const result = await acceptRollover({
      environmentId,
      input: { threadId: thread.id, runId },
    });
    // Once recorded, the card follows the thread; an offer that comes back can be taken again.
    setContinuing(false);
    if (AsyncResult.isFailure(result) && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      const detail = errorDisplayMessage(cause, resolve);
      setError(
        detail === null
          ? gt`Could not continue on another account`
          : `${gt`Could not continue on another account`} ${detail}`,
      );
    }
  }
  async function toggle(action: "resume" | "snooze") {
    if (!resetAt || !runId || !canSchedule) return;
    if (action === "snooze" && !snoozed && Date.parse(resetAt) <= Date.now()) {
      setError(gt`The reset time has passed. Retry the thread manually.`);
      return;
    }
    setPending(true);
    setError(null);
    const result = await updateMetadata({
      environmentId,
      input: {
        threadId: thread.id,
        limitRecovery: {
          runId,
          resetAt,
          ...(action === "resume" ? { autoResume: !scheduled } : { snooze: !snoozed }),
        },
      },
    });
    setPending(false);
    if (AsyncResult.isFailure(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(errorDisplayMessage(cause, m) ?? gt`Could not change limit recovery.`);
    }
  }
  return (
    <View className="mx-3 mb-2 flex-row gap-2 rounded-xl border border-warning-foreground/25 bg-screen p-3">
      <View className="min-w-0 flex-1 gap-1">
        <Text className="text-sm text-warning-foreground">
          {rollover !== null && rolloverTarget !== null
            ? `${gt`Usage limit reached`}\n${rolloverDescription(
                {
                  rollover,
                  target: rolloverTarget,
                  reset: limitResetDescription(
                    { time: resetDate, resumes: resumesUpcoming, passed: resetPassed },
                    resolve,
                  ),
                  availableAt:
                    rollover.status === "waiting" && rollover.availableAt !== undefined
                      ? formatDate(rollover.availableAt)
                      : null,
                },
                resolve,
              )}`
            : resetDate !== null
              ? resumesUpcoming
                ? gt`Usage limit reached. Resumes ${{ date: resetDate }}.`
                : resetPassed
                  ? gt`Usage limit reached. Reset ${{ date: resetDate }}.`
                  : gt`Usage limit reached. Resets ${{ date: resetDate }}.`
              : gt`Usage limit reached. The provider did not report a reset time. Retry manually when your limit is available.`}
        </Text>
        {canSchedule || offered ? (
          // The margins cancel the 44pt touch height so the links sit 8pt under the text.
          <View className="-mb-3 -mt-2 flex-row flex-wrap gap-x-4">
            {offered ? (
              <RecoveryAction
                label={continuing ? gt`Continuing…` : gt`Continue on ${{ target: rolloverTarget }}`}
                disabled={continuing || pending}
                onPress={() => void continueElsewhere()}
              />
            ) : null}
            {canSchedule ? (
              <>
                <RecoveryAction
                  label={
                    scheduled
                      ? gt`Cancel auto-resume`
                      : resetPassed
                        ? gt`Resume now`
                        : gt`Resume at reset`
                  }
                  disabled={pending || continuing}
                  onPress={() => void toggle("resume")}
                />
                <RecoveryAction
                  label={snoozed ? gt`Wake now` : gt`Snooze until reset`}
                  disabled={pending || continuing || (!snoozed && resetPassed)}
                  onPress={() => void toggle("snooze")}
                />
              </>
            ) : null}
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" className="text-sm text-destructive">
            {error}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function RecoveryAction(props: {
  readonly label: string;
  readonly role?: "button" | "link";
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={props.role ?? "button"}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      hitSlop={{ left: 8, right: 8 }}
      onPress={props.onPress}
      className="min-h-11 justify-center active:opacity-70"
    >
      <Text
        className={
          props.disabled
            ? "text-sm font-noli-medium text-foreground-muted"
            : "text-sm font-noli-medium text-primary-text"
        }
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
