import { runAtomCommand } from "@noli/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ThreadId,
  ThreadReferenceId,
  ThreadReferenceState,
} from "@noli/contracts";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadReferenceCommands } from "../../state/threads";

const REVOCABLE: Record<ThreadReferenceState, boolean> = {
  pending: true,
  active: true,
  unavailable: true,
  revoked: false,
  expired: false,
};

function stateText(state: ThreadReferenceState): string {
  switch (state) {
    case "pending":
      return m(msg("Live access is pending until this message is sent"));
    case "active":
      return m(msg("Live read access is available"));
    case "revoked":
      return m(msg("Live access was revoked"));
    case "expired":
      return m(msg("Live access expired"));
    case "unavailable":
      return m(msg("Live access is unavailable"));
  }
}

/**
 * A sent thread chip's live reference, as the desktop's `ThreadReferenceStatus`: its state, asked
 * when the chip is pressed, a way to revoke it, and the thread itself.
 */
export async function presentThreadReferenceStatus(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly referenceId: ThreadReferenceId;
  readonly openThread: () => void;
}): Promise<void> {
  if (!appAtomRegistry.get(threadReferenceCommands.status.permissionAtom(input.environmentId))) {
    input.openThread();
    return;
  }
  const target = {
    environmentId: input.environmentId,
    input: { threadId: input.threadId, referenceId: input.referenceId },
  };
  const result = await runAtomCommand(appAtomRegistry, threadReferenceCommands.status, target, {
    reportFailure: false,
  });
  const state: ThreadReferenceState =
    result._tag === "Success" ? result.value.state : "unavailable";
  const canRevoke =
    REVOCABLE[state] &&
    appAtomRegistry.get(threadReferenceCommands.revoke.permissionAtom(input.environmentId));
  Dialog.alert(m(msg("Live access")), stateText(state), [
    { text: m(msg("Open thread")), onPress: input.openThread },
    ...(canRevoke
      ? [
          {
            text: m(msg("Revoke live access")),
            style: "destructive" as const,
            onPress: () => {
              void runAtomCommand(appAtomRegistry, threadReferenceCommands.revoke, target, {
                reportFailure: false,
              }).then((revoked) => {
                Dialog.alert(
                  m(msg("Live access")),
                  revoked._tag === "Success"
                    ? stateText("revoked")
                    : m(msg("The machine or its Mesh connection did not answer.")),
                );
              });
            },
          },
        ]
      : []),
    { text: m(msg("Cancel")), style: "cancel" as const },
  ]);
}
