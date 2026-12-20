import { useAtomValue } from "@effect/atom-react";
import {
  anyAccountDriverOf,
  PREWALK_PLANNER_DRIVERS,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
} from "@noli/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";

/**
 * Plan first, armed per composer (a new task's draft, or a thread), as the desktop's
 * `planFirstArms`: the next message plans in plan mode, then another turn carries the plan out.
 * Kept in memory, as there; the arm's moment tells one arm from a later one.
 */
const planFirstArmsAtom = Atom.make<ReadonlyMap<string, number>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:plan-first-arms"),
);

export function usePlanFirstArmed(key: string | null): boolean {
  const arms = useAtomValue(planFirstArmsAtom);
  return key !== null && arms.has(key);
}

export function readPlanFirstArm(key: string): number | undefined {
  return appAtomRegistry.get(planFirstArmsAtom).get(key);
}

export function armPlanFirst(key: string, at: number = Date.now()): void {
  const next = new Map(appAtomRegistry.get(planFirstArmsAtom));
  next.set(key, at);
  appAtomRegistry.set(planFirstArmsAtom, next);
}

/** Disarms the composer; given an arm, only that one, so a later arm made meanwhile stays. */
export function disarmPlanFirst(key: string, arm?: number): void {
  const current = appAtomRegistry.get(planFirstArmsAtom);
  if (!current.has(key) || (arm !== undefined && current.get(key) !== arm)) return;
  const next = new Map(current);
  next.delete(key);
  appAtomRegistry.set(planFirstArmsAtom, next);
}

/** Whether a turn on this instance can plan: only Claude and Codex plan in plan mode. */
export function canPlanFirstOn(
  instanceId: ProviderInstanceId,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver">>,
): boolean {
  const driver =
    providers.find((provider) => provider.instanceId === instanceId)?.driver ??
    anyAccountDriverOf(instanceId);
  return driver !== undefined && PREWALK_PLANNER_DRIVERS.includes(driver);
}

/**
 * Whether the next message can go as Plan first: the machine's planning model ("Plan on"), or the
 * thread's own when none is set, can plan.
 */
export function canSendPlanFirst(
  threadInstanceId: ProviderInstanceId,
  savedPlanner: ModelSelection | null | undefined,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver">>,
): boolean {
  return canPlanFirstOn(savedPlanner?.instanceId ?? threadInstanceId, providers);
}

/**
 * `canSendPlanFirst` on a machine's config, false until it loads. The composer's chip and both
 * sends use it, so a message never goes as Plan first while the chip does not say so.
 */
export function canSendPlanFirstOn(
  threadInstanceId: ProviderInstanceId,
  config: Pick<ServerConfig, "settings" | "providers"> | null | undefined,
): boolean {
  return (
    config != null &&
    canSendPlanFirst(
      threadInstanceId,
      config.settings.accountRouting.prewalk.from,
      config.providers,
    )
  );
}

/**
 * Whether the machine's config rules out a held arm, as the desktop's composer decides it: its
 * providers are known and the planner can't plan. The arm then ends, so it can't come back by
 * itself when a planner does. Before the providers load, it waits.
 */
export function planFirstRuledOut(
  threadInstanceId: ProviderInstanceId,
  config: Pick<ServerConfig, "settings" | "providers"> | null | undefined,
): boolean {
  return (
    config != null && config.providers.length > 0 && !canSendPlanFirstOn(threadInstanceId, config)
  );
}

/**
 * Whether the composer offers Plan first at all, as on the desktop: some enabled provider can
 * plan, even when the thread's model cannot (the control then shows, switched off and disabled).
 */
export function planFirstOffered(
  threadInstanceId: ProviderInstanceId,
  savedPlanner: ModelSelection | null | undefined,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "enabled">>,
): boolean {
  return (
    canSendPlanFirst(threadInstanceId, savedPlanner, providers) ||
    providers.some(
      (provider) => provider.enabled && PREWALK_PLANNER_DRIVERS.includes(provider.driver),
    )
  );
}
