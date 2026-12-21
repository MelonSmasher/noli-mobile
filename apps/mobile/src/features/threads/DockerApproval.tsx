import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@noli/client-runtime/errors";
import {
  approvalTextParts,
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
import * as Clipboard from "expo-clipboard";
import { Pressable, Text as NativeText, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Button } from "../../components/ui/Button";
import { dockerEnvironment } from "../../state/docker";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  cutAsFact,
  cutWhole,
  DOCKER_FACT_LIMIT,
  dockerApprovalAnswers,
  dockerApprovalQuestion,
  dockerFactLabel,
  dockerWhyAsked,
} from "./docker-approval";

/**
 * A value the agent chose, as it will run: characters a screen would not draw are shown by name,
 * and a cut one is marked. Runs only tint, in the font around them: Android lays out wrapped text
 * of two fonts shorter than it draws, cutting off its last lines.
 */
function Runs(props: { readonly text: string; readonly whole: boolean }) {
  const { parts, tail, hiddenLength } = approvalTextParts(
    props.text,
    props.whole ? undefined : DOCKER_FACT_LIMIT,
  );
  const draw = (list: ReadonlyArray<ApprovalTextPart>) =>
    list.map((part, index) =>
      part.named ? (
        // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
        <NativeText key={index} className="text-warning-foreground">
          {part.text}
        </NativeText>
      ) : (
        part.text
      ),
    );
  return (
    <NativeText>
      {draw(parts)}
      {hiddenLength > 0 ? <NativeText className="text-warning-foreground">…</NativeText> : null}
      {draw(tail)}
    </NativeText>
  );
}

/** A value on its own line, selectable, never hyphenated: a path must read as it is. */
function Value(props: {
  readonly text: string;
  readonly whole: boolean;
  readonly mono?: boolean;
  readonly muted?: boolean;
}) {
  return (
    <Text
      selectable
      android_hyphenationFrequency="none"
      className={`${props.mono ? "font-mono" : "font-sans"} text-sm leading-normal ${
        props.muted ? "text-foreground-muted" : "text-foreground"
      }`}
    >
      <Runs text={props.text} whole={props.whole} />
    </Text>
  );
}

/** A sentence that names values: selectable whole, never hyphenated. */
function Sentence(props: { readonly className: string; readonly children: ReactNode }) {
  return (
    <Text selectable android_hyphenationFrequency="none" className={props.className}>
      {props.children}
    </Text>
  );
}

const HEADLINE = "font-noli-bold text-base leading-snug text-foreground";
const BODY = "font-sans text-sm leading-normal text-foreground";

/**
 * While the card cuts a value it shows, "Show all" shows every value whole. A value too long even
 * then is copied whole instead: Always may allow what a cut hid.
 */
function WholeValues(props: {
  readonly shown: ReadonlyArray<string>;
  readonly whole: boolean;
  readonly onShowAll: () => void;
}) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  const tooLong = props.whole ? props.shown.filter(cutWhole) : [];
  if (!props.whole && !props.shown.some(cutAsFact)) return null;
  if (props.whole && tooLong.length === 0) return null;
  const copy = () => {
    // The only way to read these whole, so a failure says so; Copy stays, to try again.
    void Clipboard.setStringAsync(tooLong.join("\n\n")).then(
      () => setCopied(true),
      () => Dialog.alert(gt`Could not copy`, gt`Try again.`),
    );
  };
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.whole ? copy : props.onShowAll}
      hitSlop={8}
      className="self-start"
    >
      <Text className="font-noli-bold text-xs text-foreground-secondary underline">
        {props.whole ? (copied ? gt`Copied` : gt`Copy`) : gt`Show all`}
      </Text>
    </Pressable>
  );
}

/** Codex's sandbox blocked a Docker command: Noli asks, in its own words, to run it outside. */
export function DockerCodexQuestion(props: { readonly operation: string }) {
  const [whole, setWhole] = useState(false);
  return (
    <View className="gap-2">
      <Sentence className={BODY}>
        <T>
          Codex's sandbox blocks Docker. Run{" "}
          <Var>
            <Runs text={props.operation} whole={whole} />
          </Var>{" "}
          outside it? Noli checks what it sends through this thread's Docker socket, but outside the
          sandbox it can also write files outside the workspace (<NativeText>docker cp</NativeText>
          {", "}
          <NativeText>build -o</NativeText>
          ).
        </T>
      </Sentence>
      <WholeValues shown={[props.operation]} whole={whole} onShowAll={() => setWhole(true)} />
    </View>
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
  const [whole, setWhole] = useState(false);
  const { detail, project } = props;
  const question = dockerApprovalQuestion(detail);
  if (question.kind === "access") {
    const shown = [
      detail.resource,
      detail.operation,
      detail.breaks.join("; "),
      ...question.stacks.flatMap((stack) => [stack.value, (stack.members ?? []).join(", ")]),
    ];
    return (
      <View className="gap-2.5">
        <Sentence className={HEADLINE}>
          <T>
            Give this thread access to your{" "}
            <Var>
              <Runs text={detail.resource} whole={whole} />
            </Var>
            ?
          </T>
        </Sentence>
        <Fact label={gt({ context: "Docker approval fact: what the agent asks to do" })`request`}>
          <Value text={detail.operation} whole={whole} />
        </Fact>
        {question.stacks.map((stack, index) => (
          <Fact
            // oxlint-disable-next-line react/no-array-index-key -- stacks never reorder and two may share a name
            key={index}
            label={gt({ context: "Docker approval fact: a compose stack shared too" })`stack`}
          >
            <Value text={stack.value} whole={whole} mono />
            {stack.members !== undefined && stack.members.length > 0 ? (
              <Value text={stack.members.join(", ")} whole={whole} muted />
            ) : null}
          </Fact>
        ))}
        {detail.breaks.length > 0 ? (
          <Fact label={gt({ context: "Docker approval fact: what the Docker rules say" })`rules`}>
            <Value text={detail.breaks.join("; ")} whole={whole} />
          </Fact>
        ) : null}
        <Fact label={gt({ context: "Docker approval fact: what a yes leads to" })`after yes`}>
          <Sentence className={BODY}>
            <T>This thread may act on it until you revoke it in the thread's Docker panel.</T>
          </Sentence>
        </Fact>
        {question.sharesNothingElse ? (
          <Text className="font-sans text-xs text-foreground-muted">
            <T>Nothing else of yours is shared.</T>
          </Text>
        ) : null}
        <WholeValues shown={shown} whole={whole} onShowAll={() => setWhole(true)} />
      </View>
    );
  }
  if (question.kind !== "policy") return null;
  const reasons = [...new Set(question.asks.map((ask) => m(dockerWhyAsked(ask.rule, project))))];
  // What this branch draws: the question names the container for a mount, else the request.
  const shown = [
    question.mount !== null ? detail.resource : detail.operation,
    ...question.asks.flatMap((ask) => [ask.value, ask.resolved ?? ""]),
  ];
  return (
    <View className="gap-2.5">
      <Sentence className={HEADLINE}>
        {question.mount !== null ? (
          <T>
            Mount{" "}
            <Var>
              <Runs text={question.mount.value} whole={whole} />
            </Var>{" "}
            into{" "}
            <Var>
              <Runs text={detail.resource} whole={whole} />
            </Var>
            ?
          </T>
        ) : (
          <T>
            Allow{" "}
            <Var>
              <Runs text={detail.operation} whole={whole} />
            </Var>
            ?
          </T>
        )}
      </Sentence>
      {question.asks.map((ask, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- asks never reorder and two may read alike
        <Fact key={index} label={m(dockerFactLabel(ask.rule))}>
          <Value text={ask.value} whole={whole} mono={ask.rule === "bindMounts"} />
          {ask.resolved !== undefined ? (
            <Sentence className="font-sans text-sm leading-normal text-foreground-muted">
              <T>
                resolves to{" "}
                <Var>
                  <Runs text={ask.resolved} whole={whole} />
                </Var>
                , the folder Always allows
              </T>
            </Sentence>
          ) : null}
        </Fact>
      ))}
      <Fact label={gt({ context: "Docker approval fact" })`why asked`}>
        <Sentence className={BODY}>{reasons.join(" ")}</Sentence>
      </Fact>
      <WholeValues shown={shown} whole={whole} onShowAll={() => setWhole(true)} />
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
