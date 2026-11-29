import type { ForgeApprovalSubject, ForgeWriteProposal } from "@melonsmasher/noli-contracts";
import { useNavigation } from "@react-navigation/native";
import { useCallback, useState } from "react";

import type { UiErrorLike } from "../../data";
import { failureOf } from "./client";
import { useTasksClient } from "./hooks";

export interface Prepare {
  /** Prepares `proposal` for approval and opens its approval; false when nothing was prepared. */
  prepare(proposal: ForgeWriteProposal): Promise<boolean>;
  readonly busy: boolean;
  readonly error: UiErrorLike | null;
  /** The prepare was sent but its answer was lost: check the queue rather than preparing again. */
  readonly unresolved: boolean;
}

/**
 * Phone-prepared forge writes: `forge.approvals prepare` (journaled, sent
 * once, refused offline), then the approval sheet for the prepared
 * operation, where it is read again before it can be approved.
 */
export function usePrepare(machineId: string, subject: ForgeApprovalSubject): Prepare {
  const client = useTasksClient();
  const navigation = useNavigation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiErrorLike | null>(null);
  const [unresolved, setUnresolved] = useState(false);
  const prepare = useCallback(
    async (proposal: ForgeWriteProposal) => {
      setBusy(true);
      setError(null);
      setUnresolved(false);
      try {
        const outcome = await client.operate(machineId, {
          command: "forge.approvals",
          subject,
          request: { op: "prepare", proposal },
        });
        if (outcome.state === "failed") {
          setError(outcome.error);
          return false;
        }
        if (outcome.state === "unresolved" || outcome.result === null) {
          setUnresolved(true);
          return false;
        }
        if (outcome.result.op !== "approval")
          throw new Error("The machine didn't prepare an approval.");
        navigation.navigate("ForgeApproval", {
          machine: machineId,
          operation: outcome.result.data.operation.identity.operation_id,
          subject: JSON.stringify(subject),
        });
        return true;
      } catch (cause) {
        setError(failureOf(cause));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [client, machineId, subject, navigation],
  );
  return { prepare, busy, error, unresolved };
}
