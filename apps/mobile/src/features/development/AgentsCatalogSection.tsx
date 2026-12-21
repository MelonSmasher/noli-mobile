import { RuntimeRequestId } from "@noli/contracts";
import type { PendingApproval } from "@noli/client-runtime/work-log/thread-feed";
import { useState } from "react";
import { View } from "react-native";

import { BobbingGhost } from "../../components/brand/BobbingGhost";
import { GhostIcon } from "../../components/brand/GhostIcon";
import { AppText } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { noticeSymbol } from "../threads/background-work-symbol";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";

const NOTICES = [
  { id: "subagent-done", summary: "Sub-agent finished", outcome: "completed", kind: "subagent" },
  { id: "subagent-failed", summary: "Sub-agent failed", outcome: "failed", kind: "subagent" },
  { id: "task-cancelled", summary: "Task cancelled", outcome: "cancelled", kind: "delegated_task" },
  { id: "command-failed", summary: "Command failed", outcome: "failed", kind: "command" },
  { id: "command-done", summary: "Command finished", outcome: "completed", kind: "command" },
] as const;

const APPROVALS: ReadonlyArray<PendingApproval> = [
  {
    requestId: RuntimeRequestId.make("catalog-command"),
    requestKind: "command",
    createdAt: "2026-01-01T00:00:00.000Z",
    detail: "pnpm test --filter mobile",
    reason: "Run the mobile tests",
    responseCapability: "live",
  },
  {
    requestId: RuntimeRequestId.make("catalog-stale"),
    requestKind: "file-change",
    createdAt: "2026-01-01T00:00:00.000Z",
    detail: "apps/mobile/src/App.tsx",
    responseCapability: "not_resumable",
  },
];

const LONG_SEGMENTS = [
  { value: "everything", label: "Everything at once" },
  { value: "important", label: "Only the important ones" },
  { value: "nothing", label: "Nothing for now" },
];

/**
 * Development only: sub-agent and approval surfaces with made-up data, so the Maestro flows
 * (apps/mobile/e2e/maestro) can check them without a machine.
 */
export function AgentsCatalogSection() {
  const [answered, setAnswered] = useState<string | null>(null);
  const [segment, setSegment] = useState("important");
  return (
    <View className="gap-4">
      <AppText className="text-lg font-noli-semibold">Sub-agents</AppText>
      <View className="flex-row items-center gap-4">
        <View testID="catalog.ghost.moving" accessible accessibilityLabel="Moving ghost">
          <BobbingGhost size={18} tintColorClassName="accent-foreground" />
        </View>
        <GhostIcon size={24} color="#888888" />
        <GhostIcon size={32} color="#888888" />
      </View>
      <AppText className="text-lg font-noli-semibold">Notices</AppText>
      <ListSection>
        {NOTICES.map((notice) => (
          <View key={notice.id} className="flex-row items-center justify-between px-4 py-3">
            <AppText>{notice.summary}</AppText>
            <AppText
              testID={`catalog.notice.${notice.id}`}
              className="font-chrome text-chrome text-foreground-muted"
            >
              {noticeSymbol({ outcome: notice.outcome, source: sourceOf(notice.kind) }) ?? "feed"}
            </AppText>
          </View>
        ))}
      </ListSection>
      <AppText className="text-lg font-noli-semibold">Approvals</AppText>
      {APPROVALS.map((approval) => (
        <View
          key={approval.requestId}
          collapsable={false}
          testID={`catalog.approval.${approval.requestId}`}
        >
          <PendingApprovalCard
            canOperateThread
            approval={approval}
            thread={null}
            respondingApprovalId={null}
            onRespond={async (requestId, decision) => setAnswered(`${requestId}: ${decision}`)}
          />
        </View>
      ))}
      <AppText testID="catalog.approval.answer" className="font-chrome text-chrome">
        {answered ?? "No answer yet"}
      </AppText>
      <AppText className="text-lg font-noli-semibold">Long segments</AppText>
      <SegmentedControl options={LONG_SEGMENTS} selected={segment} onSelect={setSegment} />
    </View>
  );
}

function sourceOf(kind: (typeof NOTICES)[number]["kind"]) {
  return kind === "delegated_task" ? { kind, taskIds: [] } : { kind };
}
