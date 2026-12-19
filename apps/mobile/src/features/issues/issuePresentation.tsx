import { useAtomValue } from "@effect/atom-react";
import { issueWriteAccess } from "@noli/client-runtime/issue-presentation";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@noli/client-runtime/state/runtime";
import type { IssueDetail, IssueLabel, IssueState } from "@noli/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { issueStateTone, type IssueStateTone } from "../../lib/composerChipPresentation";
import { m, type MessageResolver } from "../../i18n/messages";
import { issueEnvironment } from "../../state/issues";
import { ENVIRONMENT_REQUEST_INTERRUPTED } from "../../state/query";
import { pullRequestLabelColor } from "../pull-requests/pullRequestList";
import { usePullRequestConnected } from "../pull-requests/usePullRequestConnected";
import { issueTarget, type IssueParams } from "./issueParams";

// Open and completed wear the pull request colors for open and merged; closed any other way
// than completed is grey, because work that stopped must not look like work that finished. The
// tone is the one a composer's issue chip wears, so the chip, the sheet and this screen agree.
const ISSUE_STATUS_STYLES = {
  open: {
    icon: "git.issue",
    tint: "accent-adaptive-emerald-600-400",
    text: "text-adaptive-emerald-600-400",
  },
  completed: {
    icon: "checkmark.circle",
    tint: "accent-adaptive-violet-600-400",
    text: "text-adaptive-violet-600-400",
  },
  stopped: {
    icon: "slash.circle",
    tint: "accent-icon-muted",
    text: "text-foreground-muted",
  },
} as const satisfies Record<
  IssueStateTone,
  { readonly icon: AppSymbolName; readonly tint: string; readonly text: string }
>;

export function issueStatus(state: IssueState): {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly tint: string;
  readonly text: string;
} {
  return { label: state.name, ...ISSUE_STATUS_STYLES[issueStateTone(state)] };
}

/** What this device may do to the issue, and the first thing in the way when it may not. */
export function useIssueAccess(params: IssueParams, detail: IssueDetail | null | undefined) {
  const messages = useMessages();
  const connected = usePullRequestConnected(params.environmentId);
  const canWrite = useAtomValue(
    issueEnvironment.update.permissionAtom(issueTarget(params).environmentId),
  );
  if (!detail) return null;
  const access = issueWriteAccess(detail, connected && canWrite, messages);
  return {
    ...access,
    blocked: connected
      ? canWrite
        ? access.blocked
        : messages(msg("This device isn't allowed to change source control on this environment."))
      : messages(msg("Reconnect to make changes.")),
  };
}

export function issueCommandError(
  result: AsyncResult.AsyncResult<unknown, unknown>,
  resolve: MessageResolver = m,
) {
  if (!AsyncResult.isFailure(result)) return null;
  if (isAtomCommandInterrupted(result)) return resolve(ENVIRONMENT_REQUEST_INTERRUPTED);
  const cause = squashAtomCommandFailure(result);
  return cause instanceof Error ? cause.message : resolve(msg("The tracker refused it."));
}

export function IssueLabelPill({ label }: { readonly label: IssueLabel }) {
  const color = pullRequestLabelColor(label.color);
  return (
    <View
      className="max-w-full flex-row items-center gap-1.5 rounded-2xl bg-grouped-card px-3 py-1"
      style={color ? { backgroundColor: `${color}20` } : undefined}
    >
      {color ? (
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
      ) : null}
      <Text textRole="caption" className="shrink text-foreground-muted" numberOfLines={1}>
        {label.name}
      </Text>
    </View>
  );
}
