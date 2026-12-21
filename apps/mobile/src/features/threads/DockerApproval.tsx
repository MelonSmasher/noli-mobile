import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@noli/client-runtime/errors";
import {
  approvalTextParts,
  type ApprovalTextLimit,
  type ApprovalTextPart,
} from "@noli/client-runtime/state/thread-requests";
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
import {
  dockerApprovalAnswers,
  dockerApprovalQuestion,
  dockerFactLabel,
  dockerWhyAsked,
} from "./docker-approval";

const Code = (props: { readonly children: ReactNode }) => (
  <Text className="font-mono text-sm text-foreground">{props.children}</Text>
);

/** Codex's sandbox blocked a Docker command: Noli asks, in its own words, to run it outside. */
export function DockerCodexQuestion(props: { readonly operation: string }) {
  return (
    <Text selectable className="font-sans text-sm leading-normal text-foreground">
      <T>
        Codex's sandbox blocks Docker. Run{" "}
        <Var>
          <Code>{props.operation}</Code>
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

// A fact is one line of the card: shorter than a command's box, with hidden characters still named.
const FACT_LIMIT: ApprovalTextLimit = {
  length: 600,
  namedRuns: 60,
  tailLength: 120,
  tailNamedRuns: 12,
};

/** Text the agent chose, as it will run: characters a screen would not draw are shown by name. */
function Exact(props: { readonly text: string; readonly mono?: boolean }) {
  const { parts, tail, hiddenLength } = approvalTextParts(props.text, FACT_LIMIT);
  const draw = (list: ReadonlyArray<ApprovalTextPart>) =>
    list.map((part, index) =>
      part.named ? (
        // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
        <Text key={index} className="text-warning-foreground">
          {part.text}
        </Text>
      ) : (
        part.text
      ),
    );
  return (
    <Text
      selectable
      className={
        props.mono
          ? "font-mono text-sm leading-normal text-foreground"
          : "font-sans text-sm leading-normal text-foreground"
      }
    >
      {draw(parts)}
      {hiddenLength > 0 ? <Text className="text-foreground-muted">…</Text> : null}
      {draw(tail)}
    </Text>
  );
}

function Fact(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View className="gap-0.5">
      <Text className="font-chrome text-xs text-foreground-muted">{props.label}</Text>
      {props.children}
    </View>
  );
}

/**
 * What a Docker approval asks once the server says (`asks`): a question, then its facts, as the
 * desktop shows it. Above all the folder a symlink resolves to, which is what Always allows. Null
 * for a server that sends no `asks`: the card shows its sentence instead.
 */
export function DockerApprovalQuestion(props: {
  readonly detail: DockerApprovalDetail;
  readonly project: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { detail, project } = props;
  const question = dockerApprovalQuestion(detail);
  if (question.kind === "access") {
    return (
      <View className="gap-2.5">
        <Text selectable className="font-noli-bold text-base leading-snug text-foreground">
          <T>
            Give this thread access to your{" "}
            <Var>
              <Exact text={detail.resource} />
            </Var>
            ?
          </T>
        </Text>
        <Fact label={gt({ context: "Docker approval fact: what the agent asks to do" })`request`}>
          <Exact text={detail.operation} />
        </Fact>
        {question.stacks.map((stack) => (
          <Fact
            key={stack.value}
            label={gt({ context: "Docker approval fact: a compose stack shared too" })`stack`}
          >
            <Exact text={stack.value} mono />
            {stack.members !== undefined && stack.members.length > 0 ? (
              <Exact text={stack.members.join(", ")} />
            ) : null}
          </Fact>
        ))}
        {detail.breaks.length > 0 ? (
          <Fact label={gt({ context: "Docker approval fact: what the Docker rules say" })`rules`}>
            <Exact text={detail.breaks.join("; ")} />
          </Fact>
        ) : null}
        <Fact label={gt({ context: "Docker approval fact: what a yes leads to" })`after yes`}>
          <Text className="font-sans text-sm leading-normal text-foreground">
            <T>This thread may act on it until you revoke it in the thread's Docker panel.</T>
          </Text>
        </Fact>
        {question.sharesNothingElse ? (
          <Text className="font-sans text-xs text-foreground-muted">
            <T>Nothing else of yours is shared.</T>
          </Text>
        ) : null}
      </View>
    );
  }
  if (question.kind !== "policy") return null;
  const reasons = [...new Set(question.asks.map((ask) => m(dockerWhyAsked(ask.rule, project))))];
  return (
    <View className="gap-2.5">
      <Text selectable className="font-noli-bold text-base leading-snug text-foreground">
        {question.mount !== null ? (
          <T>
            Mount{" "}
            <Var>
              <Exact text={question.mount.value} mono />
            </Var>{" "}
            into{" "}
            <Var>
              <Exact text={detail.resource} />
            </Var>
            ?
          </T>
        ) : (
          <T>
            Allow{" "}
            <Var>
              <Exact text={detail.operation} />
            </Var>
            ?
          </T>
        )}
      </Text>
      {question.asks.map((ask, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- asks never reorder and two may read alike
        <Fact key={index} label={m(dockerFactLabel(ask.rule))}>
          <Exact text={ask.value} mono={ask.rule === "bindMounts"} />
          {ask.resolved !== undefined ? (
            <Text className="font-sans text-sm leading-normal text-foreground-muted">
              <T>
                resolves to{" "}
                <Var>
                  <Exact text={ask.resolved} mono />
                </Var>
                , the folder Always allows
              </T>
            </Text>
          ) : null}
        </Fact>
      ))}
      <Fact label={gt({ context: "Docker approval fact" })`why asked`}>
        <Text className="font-sans text-sm leading-normal text-foreground">
          {reasons.join(" ")}
        </Text>
      </Fact>
    </View>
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
  /** The thread's project, named in "Always allow this folder in …". */
  readonly project: string | null;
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
  const answers = dockerApprovalAnswers(detail, permitted, props.project);

  const send = async (choice: DockerApprovalAnswer) => {
    if (responding) return;
    setResponding(true);
    setError(null);
    const result = await answer({ environmentId: thread.environmentId, input: input(choice) });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      // A refusal (DockerApprovalUnavailable) reads as its reason; a transport error in this language.
      setError(
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt`Failed to submit approval decision.`,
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
