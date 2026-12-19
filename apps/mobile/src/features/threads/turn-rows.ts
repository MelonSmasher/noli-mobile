import { accountSwitchedRunIds, type TimelineSourceRun } from "@noli/client-runtime/handoff";
import type { EnvironmentThreadShell } from "@noli/client-runtime/state/shell";
import { resolveModelShortName } from "@noli/client-runtime/provider-clients";
import type {
  ModelSelection,
  OrchestrationV2AutoModelChoice,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2PrewalkEndReason,
  OrchestrationV2Rollover,
  OrchestrationV2RunFallback,
  OrchestrationV2RunPrewalk,
  ProviderInstanceId,
  RunId,
  ServerProvider,
} from "@noli/contracts";
import { msg, select } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

/**
 * Noli's quiet rows above a user message, as the desktop's `TimelineUserMessageRow` and
 * `V2LifecycleRow` draw them, worded with the desktop's strings so its translations apply.
 */
export interface TurnRowLine {
  readonly icon: "arrow.left.arrow.right" | "wand.and.stars" | "checklist";
  readonly label: string;
  /** After the label, quieter: why, or what comes next. */
  readonly detail: string | null;
}

/** What a user message's row reads of its run: an account switch, why a plan never ran. */
export interface RunRowFacts {
  readonly userMessageId: TimelineSourceRun["userMessageId"];
  readonly providerInstanceId: ProviderInstanceId;
  readonly accountSwitched: boolean;
  readonly prewalkEnded: OrchestrationV2PrewalkEndReason | undefined;
}

/** The runs that have something to show, by id; the rest have nothing to say. */
export function runRowFacts(
  runs: ReadonlyArray<TimelineSourceRun>,
): ReadonlyMap<RunId, RunRowFacts> {
  const switched = accountSwitchedRunIds(runs);
  const facts = new Map<RunId, RunRowFacts>();
  for (const run of runs) {
    if (!switched.has(run.id) && run.prewalkEnded === undefined) continue;
    facts.set(run.id, {
      userMessageId: run.userMessageId,
      providerInstanceId: run.providerInstanceId,
      accountSwitched: switched.has(run.id),
      prewalkEnded: run.prewalkEnded,
    });
  }
  return facts;
}

/** A router's model name without its sub-provider ("Anthropic: Claude …" reads "Claude …"). */
function withoutQualifier(name: string, qualifier: string | null | undefined): string {
  const trimmed = qualifier?.trim();
  if (!trimmed) return name;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return name.replace(new RegExp(`^${escaped}(?:\\s*[.:/-]\\s*|\\s+)`, "iu"), "").trim() || name;
}

/** A model as the desktop's rows name it (`getTriggerDisplayModelName`). */
export function selectionModelName(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  if (model === undefined) return selection.model;
  const name = resolveModelShortName(model, provider?.driver) ?? model.name;
  return withoutQualifier(name, model.subProvider);
}

const instanceName = (instanceId: ProviderInstanceId, providers: ReadonlyArray<ServerProvider>) =>
  providers.find((candidate) => candidate.instanceId === instanceId)?.displayName ?? instanceId;

/** Where a fallback (or a rollover) goes: the account, the model, or both for another harness. */
export function fallbackTargetLabel(
  target: Pick<OrchestrationV2RunFallback, "to" | "step">,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const model = selectionModelName(target.to, providers);
  const account = instanceName(target.to.instanceId, providers);
  return target.step === "account"
    ? account
    : target.step === "model"
      ? model
      : `${account} ${model}`;
}

/** A failed turn the server sent again elsewhere: it stands in for the prompt it repeats. */
export function fallbackLine(
  fallback: OrchestrationV2RunFallback,
  providers: ReadonlyArray<ServerProvider>,
  resolve: MessageResolver = m,
): TurnRowLine {
  const target = fallbackTargetLabel(fallback, providers);
  const { reason } = fallback;
  return {
    icon: "arrow.left.arrow.right",
    label: resolve(msg`Moved to ${{ target }}`),
    detail: resolve(
      msg`${select(
        { reason },
        {
          usage_limit: "Usage limit reached",
          rate_limited: "Rate limited",
          auth: "Sign-in failed",
          forbidden: "Access denied",
          not_found: "Model unavailable",
          overloaded: "Provider overloaded",
          other: "Provider error",
        },
      )}`,
    ),
  };
}

/** The turn ran on another account of the same harness than the one before it. */
export function accountSwitchLine(
  instanceId: ProviderInstanceId,
  providers: ReadonlyArray<ServerProvider>,
  resolve: MessageResolver = m,
): TurnRowLine {
  const account = instanceName(instanceId, providers);
  return {
    icon: "arrow.left.arrow.right",
    label: resolve(msg`Now on ${{ account }}`),
    detail: null,
  };
}

/** The model Auto chose for a thread's first turn and why, or why it used the default. */
export function autoModelLine(
  autoModel: OrchestrationV2AutoModelChoice,
  providers: ReadonlyArray<ServerProvider>,
  resolve: MessageResolver = m,
): TurnRowLine {
  const model = selectionModelName(autoModel.selection, providers);
  if (autoModel.outcome === "selected") {
    return {
      icon: "wand.and.stars",
      label: resolve(msg`Auto chose ${{ model }}`),
      detail: autoModel.reason ?? null,
    };
  }
  const { fallbackReason } = autoModel;
  return {
    icon: "wand.and.stars",
    label: resolve(msg`Auto used the default, ${{ model }}`),
    detail:
      fallbackReason === undefined
        ? null
        : resolve(
            msg`${select(
              { fallbackReason },
              {
                no_benchmark_data: "No benchmark data in this build",
                no_candidates: "No measured model is available",
                judge_no_opinion: "The judge's answer did not arrive or could not be read",
                judge_invalid: "The judge gave an unusable answer",
                choice_unavailable: "The chosen model became unavailable",
                already_started: "The thread had already started",
              },
            )}`,
          ) || null,
  };
}

/**
 * Plan first: on the plan turn, where it implements next or why it never will; on the turn the
 * server sent to implement, where it planned and where it implements.
 */
export function prewalkLine(
  prewalk: OrchestrationV2RunPrewalk,
  ended: OrchestrationV2PrewalkEndReason | undefined,
  providers: ReadonlyArray<ServerProvider>,
  resolve: MessageResolver = m,
): TurnRowLine {
  const planner = selectionModelName(prewalk.from, providers);
  const implementer = selectionModelName(prewalk.into, providers);
  if (prewalk.phase === "implement") {
    return {
      icon: "checklist",
      label: resolve(msg`Planned on ${{ planner }}, implementing on ${{ implementer }}`),
      detail: null,
    };
  }
  const reason = ended;
  return {
    icon: "checklist",
    label: resolve(msg`Plan first on ${{ planner }}`),
    detail:
      reason === undefined
        ? resolve(msg`Then implementing on ${{ implementer }}`)
        : resolve(
            msg`Not implemented: ${select(
              { reason },
              {
                no_plan: "no plan was proposed",
                failed: "planning failed",
                cancelled: "the handoff was cancelled",
                selection_changed: "the model was changed",
              },
            )}`,
          ),
  };
}

/**
 * Noli's standing decision for a run stopped at a usage limit: an offer to continue on another
 * account, the continuation under way, or another account freeing up at a time.
 */
export function standingRollover(
  thread: Pick<EnvironmentThreadShell, "runtime" | "latestRun" | "rollover">,
): OrchestrationV2Rollover | null {
  const runId = thread.latestRun?.runId;
  if (
    thread.runtime?.status !== "failed" ||
    thread.runtime.lastErrorClass !== "usage_limit" ||
    runId === undefined ||
    thread.rollover?.runId !== runId
  ) {
    return null;
  }
  return thread.rollover;
}

/** How the usage limit reads next to a standing rollover, worded as the desktop's banner. */
export function rolloverDescription(
  input: {
    readonly rollover: OrchestrationV2Rollover;
    /** Where it continues: `fallbackTargetLabel`. */
    readonly target: string;
    /** When the limit resets ("Resets …"), as `limitResetDescription` words it. */
    readonly reset: string;
    /** When a waiting rollover's account frees up, formatted. */
    readonly availableAt: string | null;
  },
  resolve: MessageResolver = m,
): string {
  const { rollover, target, reset, availableAt } = input;
  if (rollover.status === "offered")
    return resolve(msg`${{ reset }} · ${{ target }} has usage left`);
  if (rollover.status === "accepted") return resolve(msg`Continuing on ${{ target }}…`);
  return availableAt === null
    ? reset
    : resolve(msg`${{ reset }} · ${{ target }} has usage again ${{ time: availableAt }}`);
}

/** When the limit resets, or resumes on its own, worded as the desktop's banner. */
export function limitResetDescription(
  input: { readonly time: string | null; readonly resumes: boolean; readonly passed: boolean },
  resolve: MessageResolver = m,
): string {
  const { time } = input;
  if (time === null) return resolve(msg("Reset time unavailable; retry manually"));
  if (input.resumes) return resolve(msg`Resumes ${{ time }}`);
  return input.passed ? resolve(msg`Reset ${{ time }}`) : resolve(msg`Resets ${{ time }}`);
}

/** A user message that moved after a failure: its row stands in for the prompt it repeats. */
export const isFallbackMessage = (projectedItem: OrchestrationV2ProjectedTurnItem | undefined) =>
  projectedItem?.item.type === "user_message" && projectedItem.item.fallback !== undefined;
