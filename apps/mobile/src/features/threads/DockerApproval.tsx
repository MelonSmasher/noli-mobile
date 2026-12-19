import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@noli/client-runtime/state/runtime";
import type {
  DockerApprovalAnswer,
  DockerApprovalDetail,
  RuntimeRequestId,
  ScopedThreadRef,
} from "@noli/contracts";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { dockerEnvironment } from "../../state/docker";
import { useAtomCommand } from "../../state/use-atom-command";
import { dockerApprovalAnswers } from "./docker-approval";

const Code = (props: { readonly children: ReactNode }) => (
  <Text className="font-mono text-sm text-foreground">{props.children}</Text>
);

/** What a Docker approval asks: the server's sentence, or Codex's command in Noli's words. */
export function DockerApprovalQuestion(props: {
  readonly detail: DockerApprovalDetail;
  readonly prompt: string | undefined;
}) {
  if (props.detail.source === "codex") {
    return (
      <Text selectable className="font-sans text-sm leading-normal text-foreground">
        <T>
          Codex's sandbox blocks Docker. Run{" "}
          <Var>
            <Code>{props.detail.operation}</Code>
          </Var>{" "}
          outside it? Noli checks what it sends through this thread's Docker socket, but outside the
          sandbox it can also write files outside the workspace (<Code>docker cp</Code>
          {", "}
          <Code>build -o</Code>
          ).
        </T>
      </Text>
    );
  }
  return (
    <Text selectable className="font-sans text-sm leading-normal text-foreground-secondary">
      {props.prompt || props.detail.operation}
    </Text>
  );
}

/**
 * The answers a Docker approval takes that this session's scopes allow, sent through
 * `docker.answerApproval`: the server holds the request, so no provider answers it.
 */
export function DockerApprovalActions(props: {
  readonly thread: ScopedThreadRef;
  readonly requestId: RuntimeRequestId;
  readonly detail: DockerApprovalDetail;
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread, requestId, detail } = props;
  const answer = useAtomCommand(dockerEnvironment.answerApproval, {
    label: "answer Docker approval",
    reportFailure: false,
  });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = (choice: DockerApprovalAnswer) => ({
    threadId: thread.threadId,
    requestId,
    answer: choice,
  });
  const permission = dockerEnvironment.answerApproval.permissionAtom;
  const permitted = {
    decline: useAtomValue(permission(thread.environmentId, input("decline"))),
    allowOnce: useAtomValue(permission(thread.environmentId, input("allowOnce"))),
    allowProject: useAtomValue(permission(thread.environmentId, input("allowProject"))),
    allowThread: useAtomValue(permission(thread.environmentId, input("allowThread"))),
  };
  const answers = dockerApprovalAnswers(detail, permitted);

  const send = async (choice: DockerApprovalAnswer) => {
    if (responding) return;
    setResponding(true);
    setError(null);
    const result = await answer({ environmentId: thread.environmentId, input: input(choice) });
    // DockerApprovalUnavailable (answered elsewhere, or closed) reads as its own reason.
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error ? failure.message : gt`Failed to submit approval decision.`,
      );
    }
    setResponding(false);
  };

  if (answers.length === 0) {
    return (
      <Text className="font-sans text-sm leading-5 text-foreground-muted">
        <T>Answering Docker requests needs terminal access to this machine.</T>
      </Text>
    );
  }
  return (
    <View className="gap-2">
      {answers.map(({ choice, label }) => (
        <Button
          key={choice}
          label={m(label)}
          tone={
            choice === "allowOnce" || choice === "allowThread"
              ? "primary"
              : choice === "decline"
                ? "danger"
                : "secondary"
          }
          disabled={responding}
          onPress={() => void send(choice)}
          fullWidth
        />
      ))}
      {error !== null ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}
