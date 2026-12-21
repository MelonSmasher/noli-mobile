import { Button } from "../../components/ui/Button";
import type {
  ProviderApprovalDecision,
  ProviderApprovalOption,
  RuntimeRequestId,
  ScopedThreadRef,
} from "@noli/contracts";
import {
  type ApprovalTextPart,
  approvalTextParts,
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_QUESTION,
  pushHooksApprovalRows,
} from "@noli/client-runtime/state/thread-requests";
import { T, useGT, useMessages, plural, part as gtPart } from "gt-react-native";
import { type ComponentRef, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import type { PendingApproval } from "@noli/client-runtime/work-log/thread-feed";
import { useProject, useQuietThreadShell } from "../../state/entities";
import {
  DockerApprovalActions,
  DockerApprovalQuestion,
  DockerCodexQuestion,
} from "./DockerApproval";
import { approvalLabel, dockerApprovalQuestion } from "./docker-approval";

export interface PendingApprovalCardProps {
  readonly canOperateThread: boolean;
  readonly approval: PendingApproval;
  /** The thread the approval belongs to: a Docker approval is answered through it. */
  readonly thread: ScopedThreadRef | null;
  readonly respondingApprovalId: RuntimeRequestId | null;
  readonly onRespond: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

export function PendingApprovalCard(props: PendingApprovalCardProps) {
  const gt = useGT();
  const m = useMessages();
  const options: ReadonlyArray<ProviderApprovalOption> = props.approval.options ?? [
    { decision: "accept", label: gt`Allow once` },
    { decision: "acceptForSession", label: gt`Allow session` },
    {
      decision: "decline",
      label: gt({ context: "verb, rejects the approval request" })`Decline`,
    },
  ];
  const warning = options.find((option) => option.warning)?.warning;
  const canRespond = props.approval.responseCapability === "live";
  // The server holds a Docker approval itself: it outlives the provider process.
  const serverHeld = props.approval.responseCapability === "server";
  const disabled = !canRespond || props.respondingApprovalId === props.approval.requestId;
  const [explanationOpen, setExplanationOpen] = useState(false);
  // Noli's own question reads as the app asking: a plain sentence, then what it names.
  const { pushHooks, docker } = props.approval;
  // Read only for a Docker approval, whose lasting answer names the project.
  const shell = useQuietThreadShell(docker === undefined ? null : props.thread);
  const project = useProject(
    shell === null ? null : { environmentId: shell.environmentId, projectId: shell.projectId },
  );
  const projectTitle = project?.title ?? null;
  // A Docker question with its facts, once the server says what was asked; else its sentence.
  const dockerFacts = docker !== undefined && dockerApprovalQuestion(docker).kind !== "sentence";
  // The server's sentence for a Docker call names what the agent chose (volumes, paths), so it is
  // shown as any request is, with characters a screen would not draw named.
  const detailText = pushHooks
    ? undefined
    : docker === undefined
      ? props.approval.detail
      : dockerFacts
        ? undefined
        : props.approval.detail || docker.operation;
  const detail = detailText ? approvalTextParts(detailText) : null;
  return (
    <View className="gap-2.5 rounded-xl border border-border bg-card-alt p-4">
      <Text className="font-chrome-bold text-chrome-sm uppercase tracking-[1.1px] text-foreground-secondary">
        <T>Approval needed</T>
      </Text>
      <Text className="font-noli-bold text-lg text-foreground">
        {props.approval.requestKind !== "docker" && pushHooks
          ? m(PUSH_HOOKS_APPROVAL_QUESTION)
          : m(approvalLabel(props.approval.requestKind))}
      </Text>
      {props.approval.appName && !pushHooks ? (
        <Text className="font-sans text-sm text-foreground-muted">{props.approval.appName}</Text>
      ) : null}
      {docker?.source === "codex" ? (
        <DockerCodexQuestion operation={docker.operation} />
      ) : docker !== undefined && dockerFacts ? (
        <DockerApprovalQuestion detail={docker} project={projectTitle} />
      ) : pushHooks ? (
        <View className="gap-1.5">
          {pushHooksApprovalRows(pushHooks, m).map((row, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- rows never reorder and two hooks may read alike
            <View key={index} className="gap-0.5">
              <Text className="font-sans text-xs text-foreground-muted">{row.label}</Text>
              <Text selectable className="font-sans text-sm leading-normal text-foreground">
                {row.name ? `${row.name}  ` : null}
                <Text className="font-mono text-sm text-foreground">{row.code}</Text>
              </Text>
            </View>
          ))}
        </View>
      ) : detail ? (
        <>
          <ApprovalTextScroll parts={detail.parts} />
          {detail.hiddenLength > 0 ? (
            <>
              <Text className="font-sans text-xs leading-normal text-warning-foreground">
                {gt`${plural(
                  { count: detail.hiddenLength },
                  {
                    one: gtPart`… ${{ hidden: detail.hiddenLength.toLocaleString() }} character in the middle is not shown.`,
                    other: gtPart`… ${{ hidden: detail.hiddenLength.toLocaleString() }} characters in the middle are not shown.`,
                  },
                )} The text ends with:`}
              </Text>
              <ApprovalTextScroll parts={detail.tail} fromEnd />
            </>
          ) : null}
        </>
      ) : null}
      {props.approval.reason ? (
        <Text className="font-sans text-xs leading-normal text-warning-foreground">
          {props.approval.reason}
        </Text>
      ) : null}
      {props.approval.fullAccessOverride ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: explanationOpen }}
          onPress={() => setExplanationOpen((open) => !open)}
        >
          <Text className="font-noli-bold text-xs text-foreground-secondary underline">
            {m(FULL_ACCESS_OVERRIDE_QUESTION)}
          </Text>
          {explanationOpen ? (
            <Text className="mt-1 font-sans text-xs leading-normal text-foreground-muted">
              {fullAccessOverrideExplanation(props.approval.fullAccessOverride, m)}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
      {!canRespond && !serverHeld ? (
        <Text className="font-sans text-sm leading-5 text-foreground-muted">
          <T>
            The provider process for this request is no longer available. Interrupt or restart the
            run to continue.
          </T>
        </Text>
      ) : null}
      {warning ? (
        <Text className="font-sans text-xs leading-normal text-warning-foreground">{warning}</Text>
      ) : null}
      {serverHeld ? (
        docker && props.thread !== null ? (
          <DockerApprovalActions
            thread={props.thread}
            requestId={props.approval.requestId}
            detail={docker}
            project={projectTitle}
          />
        ) : null
      ) : (
        <View className="gap-2">
          {options.map((option) => (
            <Button
              key={option.decision}
              label={option.label}
              tone={
                option.decision === "accept"
                  ? "primary"
                  : option.decision === "decline"
                    ? "danger"
                    : "secondary"
              }
              disabled={disabled || !props.canOperateThread}
              onPress={() => void props.onRespond(props.approval.requestId, option.decision)}
              fullWidth
            />
          ))}
        </View>
      )}
      {!props.canOperateThread && !serverHeld ? (
        <Text className="font-sans text-xs text-foreground-muted">
          <T>This connection cannot respond to approvals.</T>
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Approval text in a height-capped box that scrolls on its own, so long prompts never push
 * the approval buttons off-screen. When `fromEnd` is set, the box opens on its last line.
 */
function ApprovalTextScroll(props: {
  readonly parts: ReadonlyArray<ApprovalTextPart>;
  readonly fromEnd?: boolean;
}) {
  const box = useRef<ComponentRef<typeof ScrollView>>(null);
  return (
    <ScrollView
      ref={box}
      className="max-h-40 grow-0"
      nestedScrollEnabled
      alwaysBounceVertical={false}
      onContentSizeChange={
        props.fromEnd ? () => box.current?.scrollToEnd({ animated: false }) : undefined
      }
    >
      <ApprovalTextParts parts={props.parts} />
    </ScrollView>
  );
}

function ApprovalTextParts(props: { readonly parts: ReadonlyArray<ApprovalTextPart> }) {
  return (
    <Text className="font-sans text-sm leading-normal text-foreground-secondary">
      {props.parts.map((part, index) =>
        part.named ? (
          // Tinted only: a second font inside wrapped lines makes Android lay the text out shorter
          // than it draws, which cuts off its last lines.
          // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
          <Text key={index} className="text-warning-foreground">
            {part.text}
          </Text>
        ) : (
          part.text
        ),
      )}
    </Text>
  );
}
