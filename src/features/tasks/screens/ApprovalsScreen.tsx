import { approvalText, repositoryIdentifier } from "@melonsmasher/noli-presentation/forge";
import { useIsFocused, useNavigation } from "@react-navigation/native";

import { useServers } from "../../../data";
import { EmptyState } from "../../../ui/EmptyState";
import { Notice } from "../../../ui/Notice";
import { usePendingApprovals } from "../approvals-hooks";
import { useNow } from "../hooks";
import { requesterText, type PendingApproval } from "../model/approvals";
import { approvalStatus } from "../model/wording";
import { StatusRow, TasksList, TasksScroll } from "../ui";

/** Where an approval was asked: its repository, or a thread. */
function whereText(entry: PendingApproval): string {
  const identity = entry.view.operation.identity;
  const repository = repositoryIdentifier(identity.target.repository);
  return entry.subject.kind === "thread"
    ? `${approvalText(identity.actor.login)} in a thread · ${repository}`
    : `${approvalText(identity.actor.login)} · ${repository}`;
}

/**
 * The forge approval queue across paired machines (desktop
 * `ForgeApprovalQueue`), opened from Home's banner. Each row opens the
 * approval, which reads the exact operation before it can be answered.
 */
export function ApprovalsScreen() {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const servers = useServers();
  const pending = usePendingApprovals({ enabled: focused });
  const now = useNow();
  const byMachine = servers
    .map((server) => ({
      server,
      entries: pending.filter((entry) => entry.machineId === server.machineId),
    }))
    .filter((group) => group.entries.length);
  const offline = byMachine.filter((group) => !group.server.online);
  if (!byMachine.length) {
    return (
      <TasksScroll centred testID="forgeApprovals.screen">
        <EmptyState
          title="Nothing to approve"
          detail="Forge writes waiting for your approval on any paired machine appear here."
          testID="forgeApprovals.empty"
        />
      </TasksScroll>
    );
  }
  return (
    <TasksList
      header={
        offline.length ? (
          <Notice
            tone="warn"
            title="Some machines are offline"
            detail="Their approvals are shown as last published and can't be answered until they reconnect."
            testID="forgeApprovals.offline"
          />
        ) : undefined
      }
      parts={byMachine.map(({ server, entries }) => ({
        key: server.machineId,
        title: server.label,
        testID: `forgeApprovals.${server.machineId}`,
        rows: entries.map((entry) => {
          const operation = entry.view.operation.identity.operation_id;
          return {
            key: operation,
            render: () => (
              <StatusRow
                label={approvalStatus(entry.view, now).label}
                status={approvalStatus(entry.view, now)}
                description={`${whereText(entry)} · ${requesterText(entry.view)}`}
                onPress={() =>
                  navigation.navigate("ForgeApproval", {
                    machine: entry.machineId,
                    operation,
                    subject: JSON.stringify(entry.subject),
                  })
                }
                testID={`forgeApprovals.row.${operation}`}
              />
            ),
          };
        }),
      }))}
      testID="forgeApprovals.screen"
    />
  );
}
