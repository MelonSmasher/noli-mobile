import {
  type AtomCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@noli/client-runtime/state/runtime";
import type { EnvironmentId, OrchestrationMessageContext, ThreadId } from "@noli/contracts";
import { msg } from "gt-react-native";

import { m } from "../i18n/messages";
import {
  contextWithThreadReferences,
  prepareThreadReferences,
  type ThreadReferenceCalls,
  type ThreadReferenceFailure,
  type ThreadReferenceSource,
} from "../lib/thread-references";
import { appAtomRegistry } from "./atom-registry";
import { threadReferenceMachineLabel, threadReferenceSupport } from "./thread-references";
import { threadReferenceCommands } from "./threads";

function failureText(reason: ThreadReferenceFailure): string {
  switch (reason) {
    case "denied":
      return m(msg("That machine refused access to this thread."));
    case "unavailable":
      return m(msg("The machine or its Mesh connection did not answer."));
    case "capability":
      return m(msg("Update Noli on both machines and turn on Noli Mesh."));
    case "limit":
      return m(msg("Too many live references are in progress. Try again shortly."));
    case "cancelled":
      return m(msg("The conversation changed before access was granted."));
  }
}

async function call<W, A, E>(command: AtomCommand<W, A, E>, input: W): Promise<A> {
  const result = await runAtomCommand(appAtomRegistry, command, input, { reportFailure: false });
  if (result._tag === "Success") return result.value;
  throw squashAtomCommandFailure(result);
}

const calls: ThreadReferenceCalls = {
  prepare: (environmentId, input) =>
    call(threadReferenceCommands.prepare, { environmentId, input }),
  delegate: (environmentId, input) =>
    call(threadReferenceCommands.delegate, { environmentId, input }),
  activate: (environmentId, input) =>
    call(threadReferenceCommands.activate, { environmentId, input }),
  revoke: (environmentId, input) => call(threadReferenceCommands.revoke, { environmentId, input }),
};

/**
 * Issues the live grants a queued message needs, just before it is sent, and returns its context
 * carrying them; or why it can't be sent, naming the thread and the machine, as the desktop does.
 * A reference copied from an earlier message is dropped, as it belongs to that message's thread.
 */
export async function grantQueuedThreadReferences(input: {
  readonly destination: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly sources: ReadonlyArray<ThreadReferenceSource>;
  readonly context: OrchestrationMessageContext | undefined;
  readonly isCurrent: () => boolean;
}): Promise<
  | { readonly ok: true; readonly context: OrchestrationMessageContext | undefined }
  | { readonly ok: false; readonly reason: ThreadReferenceFailure; readonly message: string }
> {
  // Every machine involved must still serve references: no call goes to one that doesn't, and
  // one whose config hasn't loaded yet is waited for.
  if (input.sources.length > 0) {
    for (const environmentId of [
      input.destination.environmentId,
      ...input.sources.map((source) => source.environmentId),
    ]) {
      const support = threadReferenceSupport(environmentId);
      if (support === "unknown") return { ok: false, reason: "unavailable", message: "" };
      if (support === "refuses") {
        return {
          ok: false,
          reason: "capability",
          message: m(
            msg`Update ${{ machine: threadReferenceMachineLabel(environmentId) }} to reference its threads`,
          ),
        };
      }
    }
  }
  const outcome = await prepareThreadReferences({
    destination: input.destination,
    sources: input.sources,
    calls,
    isCurrent: input.isCurrent,
  });
  if (outcome.ok)
    return { ok: true, context: contextWithThreadReferences(input.context, outcome.grants) };
  const title = m(
    msg`Couldn't authorize ${{ title: outcome.source.title }} on ${{ machine: threadReferenceMachineLabel(outcome.source.environmentId) }}`,
  );
  return { ok: false, reason: outcome.reason, message: `${title}. ${failureText(outcome.reason)}` };
}
