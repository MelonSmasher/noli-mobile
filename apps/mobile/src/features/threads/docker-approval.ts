import type { DockerApprovalAnswer, DockerApprovalDetail } from "@noli/contracts";
import type { PendingApproval } from "@noli/client-runtime/work-log/thread-feed";
import { msg, type Msg } from "gt-react-native";

const ANSWER_ORDER = ["decline", "allowProject", "allowOnce", "allowThread"] as const;

const ANSWER_LABELS = {
  decline: msg({ context: "verb, response to an approval request" })`Decline`,
  allowOnce: msg("Allow once"),
  allowProject: msg("Always for this project"),
  allowThread: msg("Allow for this thread"),
  allowProjectCodex: msg("Always for Docker in this project"),
} as const;

/**
 * The answers to offer, in the desktop's order: those the approval takes that this session may
 * give. "Always for this project" names Docker when Codex asks, since it allows any command there.
 */
export function dockerApprovalAnswers(
  detail: Pick<DockerApprovalDetail, "answers" | "source">,
  permitted: Readonly<Record<DockerApprovalAnswer, boolean>>,
): ReadonlyArray<{ readonly choice: DockerApprovalAnswer; readonly label: string | Msg }> {
  return ANSWER_ORDER.filter((choice) => detail.answers.includes(choice) && permitted[choice]).map(
    (choice) => ({
      choice,
      label:
        choice === "allowProject" && detail.source === "codex"
          ? ANSWER_LABELS.allowProjectCodex
          : ANSWER_LABELS[choice],
    }),
  );
}

/** The approval's title, as the desktop's row names it. */
export const DOCKER_APPROVAL_LABEL = msg("Docker approval");

const APPROVAL_LABELS = {
  command: msg("Command approval"),
  "file-change": msg("File change approval"),
  "file-read": msg("File read approval"),
  permission: msg("App permission approval"),
  "mcp-elicitation": msg("App access approval"),
  docker: DOCKER_APPROVAL_LABEL,
} satisfies Record<PendingApproval["requestKind"], string>;

// A kind a newer server adds is still named as an approval, never by its raw value.
const APPROVAL_FALLBACK = msg({ context: "thread status, waiting for approval" })`Approval`;

/** What an approval asks, as desktop's approval row names it: never the raw request kind. */
export function approvalLabel(requestKind: PendingApproval["requestKind"]): string | Msg {
  // Own keys only, so a kind named like an inherited property ("constructor") still falls back.
  return Object.hasOwn(APPROVAL_LABELS, requestKind)
    ? APPROVAL_LABELS[requestKind as keyof typeof APPROVAL_LABELS]
    : APPROVAL_FALLBACK;
}
