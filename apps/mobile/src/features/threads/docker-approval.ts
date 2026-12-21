import type {
  DockerApprovalAnswer,
  DockerApprovalAsk,
  DockerApprovalDetail,
  DockerPolicyRule,
} from "@noli/contracts";
import {
  approvalTextParts,
  type ApprovalTextLimit,
} from "@noli/client-runtime/state/thread-requests";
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
 * give. "Always for this project" names Docker when Codex asks, since it allows any command there,
 * and names what it allows, in which project, when the server says what was asked.
 */
export function dockerApprovalAnswers(
  detail: Pick<DockerApprovalDetail, "answers" | "source" | "asks">,
  permitted: Readonly<Record<DockerApprovalAnswer, boolean>>,
  project: string | null = null,
): ReadonlyArray<{ readonly choice: DockerApprovalAnswer; readonly label: string | Msg }> {
  const asks = detail.asks?.filter(isPolicyAsk) ?? [];
  const lasting = (): string | Msg =>
    detail.source === "codex"
      ? ANSWER_LABELS.allowProjectCodex
      : asks.length > 0 && project !== null
        ? lastingLabel(asks, project)
        : ANSWER_LABELS.allowProject;
  return ANSWER_ORDER.filter((choice) => detail.answers.includes(choice) && permitted[choice]).map(
    (choice) => ({ choice, label: choice === "allowProject" ? lasting() : ANSWER_LABELS[choice] }),
  );
}

/** One thing a policy rule asks about: a folder, capabilities, addresses. */
export type DockerPolicyAsk = DockerApprovalAsk & { readonly rule: DockerPolicyRule };
const isPolicyAsk = (ask: DockerApprovalAsk): ask is DockerPolicyAsk => ask.rule !== "stack";

/**
 * What a Docker approval asks, as the desktop reads it: a question and its facts once the server
 * says what was asked (`asks`), else the server's sentence as before.
 */
export type DockerApprovalQuestion =
  | { readonly kind: "codex" }
  | {
      /** Access to resources of yours, and the compose stacks the answer shares too. */
      readonly kind: "access";
      readonly stacks: ReadonlyArray<DockerApprovalAsk>;
      /** Only a server that lists the stacks a grant shares can say nothing else is. */
      readonly sharesNothingElse: boolean;
    }
  | {
      readonly kind: "policy";
      readonly asks: ReadonlyArray<DockerPolicyAsk>;
      /** One folder: "Mount it into the container?", else "Allow the request?". */
      readonly mount: DockerPolicyAsk | null;
    }
  | { readonly kind: "sentence" };

export function dockerApprovalQuestion(detail: DockerApprovalDetail): DockerApprovalQuestion {
  if (detail.source === "codex") return { kind: "codex" };
  if (detail.rule === "access" && detail.asks !== undefined) {
    const stacks = detail.asks.filter((ask) => ask.rule === "stack");
    return { kind: "access", stacks, sharesNothingElse: stacks.length === 0 };
  }
  const asks = detail.asks?.filter(isPolicyAsk) ?? [];
  if (asks.length === 0) return { kind: "sentence" };
  const [first] = asks;
  return {
    kind: "policy",
    asks,
    mount: asks.length === 1 && first?.rule === "bindMounts" ? first : null,
  };
}

const FACT_LABELS = {
  bindMounts: msg({ context: "Docker approval fact: a host folder" })`folder`,
  privileged: msg({ context: "Docker approval fact" })`privileged`,
  capabilities: msg({ context: "Docker approval fact: Linux capabilities" })`capabilities`,
  securityOptions: msg({ context: "Docker approval fact: seccomp, AppArmor" })`security`,
  devices: msg({ context: "Docker approval fact: host devices" })`devices`,
  gpus: msg({ context: "Docker approval fact" })`GPUs`,
  sysctls: msg({ context: "Docker approval fact: kernel parameters" })`sysctls`,
  hostNamespaces: msg({ context: "Docker approval fact: Linux namespaces" })`namespaces`,
  volumeDrivers: msg({ context: "Docker approval fact" })`volume driver`,
  publishedPorts: msg({ context: "Docker approval fact: network addresses" })`ports on`,
} satisfies Record<DockerPolicyRule, string | Msg>;

/** A fact's label, as the desktop's approval names it. */
export const dockerFactLabel = (rule: DockerPolicyRule): string | Msg => FACT_LABELS[rule];

/** Why the rule asked, in the words the desktop's Docker settings use for it. */
export function dockerWhyAsked(rule: DockerPolicyRule, project: string | null): string | Msg {
  switch (rule) {
    case "bindMounts":
      return project === null
        ? msg`It is outside the project and its worktrees, and folders outside the project are set to Ask.`
        : msg`It is outside ${{ project }} and its worktrees, and folders outside the project are set to Ask.`;
    case "privileged":
      return msg`Privileged containers are set to Ask.`;
    case "capabilities":
      return msg`Added capabilities are set to Ask.`;
    case "securityOptions":
      return msg`Unconfined security options are set to Ask.`;
    case "devices":
      return msg`Host devices are set to Ask.`;
    case "gpus":
      return msg`GPUs are set to Ask.`;
    case "sysctls":
      return msg`Kernel parameters are set to Ask.`;
    case "hostNamespaces":
      return msg`Host namespaces are set to Ask.`;
    case "volumeDrivers":
      return msg`Volume drivers and options are set to Ask.`;
    case "publishedPorts":
      return msg`Ports open to the network are set to Ask.`;
  }
}

/** What Always allows, named: "Always allow this folder in catalog". */
function lastingLabel(asks: ReadonlyArray<DockerPolicyAsk>, project: string): string | Msg {
  const rules = [...new Set(asks.map((ask) => ask.rule))];
  const [rule] = rules;
  if (rules.length !== 1 || rule === undefined) return msg`Always allow these in ${{ project }}`;
  switch (rule) {
    case "bindMounts":
      return asks.length === 1
        ? msg`Always allow this folder in ${{ project }}`
        : msg`Always allow these folders in ${{ project }}`;
    case "privileged":
      return msg`Always allow privileged containers in ${{ project }}`;
    case "capabilities":
      return msg`Always allow added capabilities in ${{ project }}`;
    case "securityOptions":
      return msg`Always allow unconfined security options in ${{ project }}`;
    case "devices":
      return msg`Always allow host devices in ${{ project }}`;
    case "gpus":
      return msg`Always allow GPUs in ${{ project }}`;
    case "sysctls":
      return msg`Always allow kernel parameters in ${{ project }}`;
    case "hostNamespaces":
      return msg`Always allow host namespaces in ${{ project }}`;
    case "volumeDrivers":
      return msg`Always allow volume drivers in ${{ project }}`;
    case "publishedPorts":
      return msg`Always allow open ports in ${{ project }}`;
  }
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

/** A fact is one line of the card: shorter than a command's box, with hidden characters still named. */
export const DOCKER_FACT_LIMIT: ApprovalTextLimit = {
  length: 600,
  namedRuns: 60,
  tailLength: 120,
  tailNamedRuns: 12,
};

/**
 * Whether the card cuts `text` to a fact's length, by length or by its hidden characters: "Show
 * all" then shows every value whole, since Always may allow what the cut hid.
 */
export const cutAsFact = (text: string) =>
  approvalTextParts(text, DOCKER_FACT_LIMIT).hiddenLength > 0;

/**
 * Whether `text` is cut even shown whole, past the bound any approval text is laid out to (rule
 * 8): it can then be copied whole instead.
 */
export const cutWhole = (text: string) => approvalTextParts(text).hiddenLength > 0;
