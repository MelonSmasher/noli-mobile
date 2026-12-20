import { errorDisplayMessage } from "@noli/client-runtime/errors";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  type RunId,
  type RuntimeMode,
  type ScopedThreadRef,
} from "@noli/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { uuidv4 } from "../../lib/uuid";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { setThreadComposerError } from "../../state/thread-composer-error";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useComposerDraftSettings } from "../../state/use-composer-drafts";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import {
  prewalkRestartInputs,
  prewalkRestartProblem,
  prewalkSuggestionFor,
} from "./prewalk-suggestion";

/**
 * Automatic prewalk's offer to restart the running turn as Plan first, as on the desktop: one
 * press queues the same prompt as Plan first and stops the turn; dismissing keeps it running.
 */
export function PrewalkSuggestionCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly threadRuntimeMode: RuntimeMode;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const threadKey = scopedThreadKey(props.threadRef.environmentId, props.threadRef.threadId);
  // The composer's runtime, as a message sent from it would carry.
  const runtimeMode = useComposerDraftSettings(threadKey).runtimeMode ?? props.threadRuntimeMode;
  const structure = useQuietThreadStructure(props.threadRef);
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  // Per run, as on the desktop: a later suggestion on another turn shows again.
  const [dismissedRunId, setDismissedRunId] = useState<RunId | null>(null);
  // Two presses before the card hides must not queue the plan twice.
  const restartedRunId = useRef<RunId | null>(null);
  const suggestion = structure === null ? null : prewalkSuggestionFor(structure.projection);
  if (suggestion === null || suggestion.runId === dismissedRunId) return null;

  const restartAsPlanFirst = async () => {
    if (restartedRunId.current === suggestion.runId) return;
    restartedRunId.current = suggestion.runId;
    setDismissedRunId(suggestion.runId);
    const { start, interrupt } = prewalkRestartInputs(suggestion, MessageId.make(uuidv4()));
    // The plan turn queues first, so a refused send leaves the running turn untouched.
    const started = await startTurn({
      environmentId: props.threadRef.environmentId,
      input: {
        ...start,
        creationSource: "mobile",
        runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      },
    });
    const stopped = AsyncResult.isFailure(started)
      ? undefined
      : await interruptTurn({ environmentId: props.threadRef.environmentId, input: interrupt });
    const problem = prewalkRestartProblem(started, stopped);
    if (problem === null) return;
    setThreadComposerError(
      threadKey,
      problem.kind === "unconfirmed"
        ? gt`Plan first wasn't confirmed, so this turn keeps running. The plan may still be queued.`
        : problem.kind === "not-stopped"
          ? gt`Plan first is queued, but this turn couldn't be stopped. The plan runs after it.`
          : (errorDisplayMessage(problem.error, resolve) ?? gt`Could not plan first.`),
    );
  };

  return (
    <PrewalkSuggestionNotice
      onPlanFirst={() => void restartAsPlanFirst()}
      onKeep={() => setDismissedRunId(suggestion.runId)}
    />
  );
}

/** The card itself: the offer, and its two answers. */
export function PrewalkSuggestionNotice(props: {
  readonly onPlanFirst: () => void;
  readonly onKeep: () => void;
}) {
  const gt = useGT();
  return (
    <View className="mx-3 mb-2 flex-row gap-3 rounded-xl border border-border bg-screen p-3">
      <View className="pt-0.5">
        <SymbolView name="checklist" size={16} tintColorClassName="accent-icon-muted" />
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <Text className="text-sm font-noli-medium text-foreground">
          {gt`This task may go better planned first`}
        </Text>
        <Text className="text-sm text-foreground-muted">
          {gt`Plan first restarts it: it plans, then implements the plan.`}
        </Text>
        {/* The margins cancel the 44pt touch height so the actions sit 8pt under the text. */}
        <View className="-mb-3 -mt-2 flex-row flex-wrap gap-x-4">
          <SuggestionAction
            label={gt({ context: "restart the running turn as Plan first" })`Plan first`}
            emphasized
            onPress={props.onPlanFirst}
          />
          <SuggestionAction label={gt`Keep this turn running`} onPress={props.onKeep} />
        </View>
      </View>
    </View>
  );
}

function SuggestionAction(props: {
  readonly label: string;
  readonly emphasized?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={{ left: 8, right: 8 }}
      onPress={props.onPress}
      className="min-h-11 justify-center active:opacity-70"
    >
      <Text
        className={
          props.emphasized
            ? "text-sm font-noli-medium text-primary-text"
            : "text-sm font-noli-medium text-foreground-muted"
        }
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
