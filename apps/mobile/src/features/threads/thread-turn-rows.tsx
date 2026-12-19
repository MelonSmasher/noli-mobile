import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@noli/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  RunId,
  ServerProvider,
  ThreadId,
} from "@noli/contracts";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import type { ColorValue } from "react-native";

import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { ThreadContextDivider } from "./thread-context-divider";
import { ThreadModelSwitchDivider } from "./thread-handoff-row";
import {
  accountSwitchLine,
  autoModelLine,
  fallbackLine,
  prewalkLine,
  type RunRowFacts,
  runRowFacts,
  type TurnRowLine,
} from "./turn-rows";

const EMPTY_FACTS: ReadonlyMap<RunId, RunRowFacts> = new Map();
const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];
// Atom.family needs a primitive key; environment and thread ids hold no NUL.
const KEY_DELIMITER = "\u0000";

/**
 * One per thread on screen: what its rows read of its runs, the same object until that changes.
 * As on the desktop, an item inherited from a forked-from thread finds no run here.
 */
const runFactsFamily = Atom.family((key: string) => {
  const [environmentId = "", threadId = ""] = key.split(KEY_DELIMITER);
  const ref = scopeThreadRef(environmentId as EnvironmentId, threadId as ThreadId);
  let source: ReadonlyArray<unknown> | null = null;
  let signature = "";
  let previous = EMPTY_FACTS;
  return Atom.make((get) => {
    const runs = get(environmentThreadDetails.threadAtom(ref))?.projection.runs ?? [];
    // The detail changes with every streamed event; its runs, and these facts, far less often.
    if (runs === source) return previous;
    source = runs;
    const next = runRowFacts(runs);
    const nextSignature = JSON.stringify([...next]);
    if (nextSignature !== signature) {
      signature = nextSignature;
      previous = next;
    }
    return previous;
  });
});

/**
 * Noli's rows above a user message: a fresh session, a model switch, another account, Auto's
 * choice, Plan first. A turn that moved after a failure shows only where it moved, since its
 * message repeats the prompt above it.
 */
export function ThreadTurnRows(props: {
  readonly environmentId: EnvironmentId;
  /** The thread on screen, whose runs the rows read. */
  readonly threadId: ThreadId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  /** A compaction command stands in for its item: no model switch above it. */
  readonly compaction: boolean;
  readonly iconColor: ColorValue;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? NO_PROVIDERS;
  const facts = useAtomValue(
    runFactsFamily(`${props.environmentId}${KEY_DELIMITER}${props.threadId}`),
  );
  const { item } = props.projectedItem;
  if (item.type !== "user_message") return null;
  const divider = (line: TurnRowLine) => (
    <ThreadContextDivider
      icon={line.icon}
      label={line.label}
      detail={line.detail}
      iconColor={props.iconColor}
    />
  );
  if (item.fallback !== undefined) return divider(fallbackLine(item.fallback, providers, resolve));
  const run = item.runId === null ? undefined : facts.get(item.runId);
  return (
    <>
      {item.freshContext ? (
        <ThreadContextDivider
          label={gt`New session`}
          icon="arrow.clockwise"
          iconColor={props.iconColor}
        />
      ) : null}
      {!props.compaction && item.modelSwitch ? (
        <ThreadModelSwitchDivider
          environmentId={props.environmentId}
          modelSwitch={item.modelSwitch}
          iconColor={props.iconColor}
        />
      ) : null}
      {/* A steer joins its run's turn; only the message that started the run moved it. */}
      {run?.accountSwitched === true && run.userMessageId === item.messageId
        ? divider(accountSwitchLine(run.providerInstanceId, providers, resolve))
        : null}
      {item.autoModel ? divider(autoModelLine(item.autoModel, providers, resolve)) : null}
      {item.prewalk
        ? divider(prewalkLine(item.prewalk, run?.prewalkEnded, providers, resolve))
        : null}
    </>
  );
}
