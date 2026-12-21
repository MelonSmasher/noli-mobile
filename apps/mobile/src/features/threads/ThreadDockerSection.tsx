import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@noli/client-runtime/errors";
import { dockerResourceName } from "@noli/client-runtime/docker/stack-map";
import { dockerContainerStats } from "@noli/client-runtime/docker/stats";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@noli/client-runtime/state/runtime";
import type {
  DockerAccessList,
  DockerContainerState,
  DockerLane,
  DockerResourceKey,
  EnvironmentId,
  ThreadId,
} from "@noli/contracts";
import { formatBytes } from "@noli/shared/formatBytes";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { dockerEnvironment } from "../../state/docker";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  type DockerRevokeOutcome,
  type DockerRevokeStops,
  startDockerRevoke,
  threadDockerContainers,
  type ThreadDockerSignals,
} from "./thread-docker";

type Gt = ReturnType<typeof useGT>;

function dockerStateLabel(state: DockerContainerState, gt: Gt): string {
  switch (state) {
    case "running":
      return gt({ context: "Docker container state" })`running`;
    case "paused":
      return gt({ context: "Docker container state" })`paused`;
    case "created":
      return gt({ context: "Docker container state" })`created`;
    case "exited":
      return gt({ context: "Docker container state" })`exited`;
    case "dead":
      return gt({ context: "Docker container state" })`dead`;
  }
}

/** The desktop's `formatCpuPercent` in the user's locale: `6.2%` below ten, `37%` above. */
function cpuPercentFormat(locale: string) {
  const tenths = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    useGrouping: false,
  });
  const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0, useGrouping: false });
  return (percent: number) =>
    `${percent < 10 ? tenths.format(percent) : whole.format(Math.round(percent))}%`;
}

/**
 * A thread's Docker in its Background work sheet, as the desktop's thread block without its map:
 * the lane's containers with their state, CPU and memory, its Stop and Start, a waiting request
 * and the latest refusals. The streams run only while the sheet is on screen and the app in the
 * foreground.
 */
export function ThreadDockerSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly latestRunId: string | null;
  /** The thread's lane and signals, from `useThreadDockerLane` and `useThreadDockerSignals`. */
  readonly lane: DockerLane | null;
  readonly signals: ThreadDockerSignals;
  /** Resources of yours the thread has access to, from `useThreadDockerAccess`. */
  readonly access: DockerAccessList | null;
  readonly watch: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const config = useEnvironmentServerConfig(props.environmentId);
  const servesStats = config?.environment.capabilities.dockerStats === true;
  const { lane, signals } = props;
  const stats = useEnvironmentQuery(
    props.watch && servesStats && lane !== null && lane.counts.running > 0
      ? dockerEnvironment.stats({
          environmentId: props.environmentId,
          input: { scope: { kind: "thread", threadId: props.threadId }, lanes: [lane.id] },
        })
      : null,
  );
  const canOperate = useAtomValue(dockerEnvironment.stopLane.permissionAtom(props.environmentId));
  const stopLane = useAtomCommand(dockerEnvironment.stopLane, { reportFailure: false });
  const startLane = useAtomCommand(dockerEnvironment.startLane, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const cpuFormat = cpuPercentFormat(useFormattingLocale());
  const revoke = useDockerRevoke(props.environmentId, props.threadId, props.title);
  const shared = props.access?.entries ?? [];

  const laneStats = lane === null ? null : (stats.data?.lanes.get(lane.id) ?? null);
  const containers = threadDockerContainers(lane);
  const running = lane?.counts.running ?? 0;
  const stopped = (lane?.counts.containers ?? 0) - running;
  // The lane sends its first containers; the rest are counted, as the desktop's block counts them.
  const moreContainers = Math.max(0, (lane?.counts.containers ?? 0) - containers.length);
  const refusals = signals.notices.filter((notice) => notice.runId === props.latestRunId);
  const name = props.title;
  const runLaneAction = async (action: "stop" | "start") => {
    setPending(true);
    const command = action === "stop" ? stopLane : startLane;
    const result = await command({
      environmentId: props.environmentId,
      input: { owner: { kind: "thread", threadId: props.threadId } },
    });
    setPending(false);
    if (AsyncResult.isFailure(result) && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        action === "stop" ? gt`Could not stop ${{ name }}` : gt`Could not start ${{ name }}`,
        errorDisplayMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      );
    }
  };

  return (
    <View className="gap-2 pt-6">
      <View className="flex-row items-center justify-between gap-3">
        <Text className="text-sm font-noli-medium text-foreground-muted">
          {gt({ context: "thread details section" })`Docker`}
        </Text>
        {canOperate && lane !== null ? (
          <View className="flex-row gap-2">
            {running > 0 ? (
              <ControlPill
                variant="pill"
                label={gt({ context: "verb, button" })`Stop`}
                accessibilityLabel={gt`Stop ${{ name }}`}
                disabled={pending}
                onPress={() => void runLaneAction("stop")}
              />
            ) : null}
            {running === 0 && stopped > 0 ? (
              <ControlPill
                variant="pill"
                // The desktop's Docker Start is a `<T>` text; this form of the same verb carries
                // its translations to a plain label.
                label={gt({ context: "verb, boots a device" })`Start`}
                accessibilityLabel={gt`Start ${{ name }}`}
                disabled={pending}
                onPress={() => void runLaneAction("start")}
              />
            ) : null}
          </View>
        ) : null}
      </View>
      {containers.map((container) => {
        const sample =
          container.state === "running" ? dockerContainerStats(laneStats, container.id) : null;
        const reading =
          sample === null
            ? null
            : [
                gt({
                  context: "Docker stats, CPU use",
                })`cpu ${{ percent: cpuFormat(sample.cpuPercent) }}`,
                formatBytes(sample.memoryBytes),
              ].join(" · ");
        return (
          <View
            key={container.id}
            accessible
            className="flex-row items-center gap-3 border-b border-border py-3"
          >
            <SymbolView
              name="cube"
              size={15}
              tintColorClassName={
                container.state === "running" ? "accent-icon" : "accent-foreground-muted"
              }
              type="monochrome"
            />
            <View className="min-w-0 flex-1">
              <Text className="font-noli-medium text-sm text-foreground" numberOfLines={1}>
                {dockerResourceName(container)}
              </Text>
              {reading === null ? null : (
                <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                  {reading}
                </Text>
              )}
            </View>
            {container.state === undefined ? null : (
              <Text
                className={
                  container.state === "running"
                    ? "font-chrome text-xs text-foreground"
                    : "font-chrome text-xs text-foreground-muted"
                }
              >
                {dockerStateLabel(container.state, gt)}
              </Text>
            )}
          </View>
        );
      })}
      {moreContainers > 0 ? (
        <Text className="text-xs text-foreground-muted">
          {gt`and ${{ count: moreContainers }} more`}
        </Text>
      ) : null}
      {shared.length > 0 ? (
        <View className="gap-1 pt-2">
          <View className="flex-row items-center justify-between gap-3">
            <Text className="min-w-0 flex-1 font-chrome text-xs text-foreground-muted">
              {gt`Shared with thread`}
            </Text>
            {revoke.permitted && shared.length > 1 ? (
              <ControlPill
                variant="pill"
                label={gt`Revoke all`}
                disabled={revoke.pending}
                onPress={() => void revoke.start(null)}
              />
            ) : null}
          </View>
          {shared.map((entry) => (
            <View
              key={`${entry.kind}:${entry.id}`}
              className="flex-row items-center gap-3 border-b border-border py-2"
            >
              <SymbolView
                name={{ ios: "lock", android: "lock" }}
                size={14}
                tintColorClassName="accent-foreground-muted"
              />
              <Text
                className="min-w-0 flex-1 font-chrome text-xs text-foreground"
                numberOfLines={1}
              >
                {entry.name}
              </Text>
              {entry.replacement ? (
                <Text className="font-chrome text-xs text-foreground-muted">{gt`rebuilt`}</Text>
              ) : null}
              {revoke.permitted ? (
                <ControlPill
                  variant="pill"
                  label={gt`Revoke`}
                  accessibilityLabel={gt`Revoke access to ${{ name: entry.name }}`}
                  disabled={revoke.pending}
                  onPress={() => void revoke.start([{ kind: entry.kind, id: entry.id }])}
                />
              ) : null}
            </View>
          ))}
          {(props.access?.more ?? 0) > 0 ? (
            <Text className="text-xs text-foreground-muted">
              {gt`and ${{ count: props.access?.more ?? 0 }} more`}
            </Text>
          ) : null}
        </View>
      ) : null}
      {signals.waiting > 0 ? (
        <View className="flex-row items-center gap-2">
          <SymbolView name="clock" size={14} tintColorClassName="accent-foreground-muted" />
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
            <T>A Docker request waits for your answer in the thread.</T>
          </Text>
        </View>
      ) : null}
      {refusals.map((notice) => (
        <View
          key={notice.id}
          className="flex-row items-start gap-2 rounded-sm border border-warning-foreground/40 px-2 py-1.5"
        >
          <SymbolView
            name="exclamationmark.shield"
            size={14}
            tintColorClassName="accent-warning-foreground"
          />
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
            <Text className="font-chrome text-foreground">
              <T>Refused</T>
            </Text>{" "}
            {notice.message}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * Revoke's dialogs and commands for `startDockerRevoke`. Only a session that may operate the
 * machine's terminal revokes.
 */
function useDockerRevoke(environmentId: EnvironmentId, threadId: ThreadId, title: string) {
  const gt = useGT();
  const resolve = useMessages();
  const preview = useAtomCommand(dockerEnvironment.previewRevoke, { reportFailure: false });
  const revokeAccess = useAtomCommand(dockerEnvironment.revokeAccess, { reportFailure: false });
  const permitted = useAtomValue(
    dockerEnvironment.revokeAccess.permissionAtom(environmentId, { threadId }),
  );
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- tracks unmount so a late preview opens no dialog over another screen
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const outcome = <A,>(result: AtomCommandResult<A, unknown>): DockerRevokeOutcome<A> =>
    result._tag === "Success"
      ? { kind: "ok", value: result.value }
      : isAtomCommandInterrupted(result) || isAtomCommandOutcomeUnknown(result)
        ? { kind: "unknown" }
        : {
            kind: "failed",
            reason: errorDisplayMessage(squashAtomCommandFailure(result), resolve) ?? null,
          };

  const message = (stops: DockerRevokeStops | null, reason: string | null) =>
    stops === null
      ? [
          gt`The thread loses access at once and its open logs and shells on them close. Noli couldn't read which of its own containers use them; any it can't stop, the thread is told about.`,
          ...(reason === null ? [] : [reason]),
        ].join("\n\n")
      : stops.length === 0
        ? gt`The thread loses access at once and its open logs and shells on them close. Noli found none of its own containers using them; any it couldn't check, the thread is told about.`
        : gt`The thread loses access at once and its open logs and shells on them close. These containers of its own use them and are stopped: ${{ containers: stops.map((stop) => stop.name).join(", ") }}.`;

  const start = (resources: ReadonlyArray<DockerResourceKey> | null) =>
    startDockerRevoke(
      {
        inFlight,
        preview: async (input) => {
          const read = outcome(await preview({ environmentId, input }));
          return read.kind === "ok" ? { kind: "ok", value: read.value.stops } : read;
        },
        revoke: async (input) => outcome(await revokeAccess({ environmentId, input })),
        ask: ({ stops, reason, changed, onConfirm, onCancel }) =>
          Dialog.confirm({
            title: gt`Revoke ${{ thread: title }}’s access?`,
            message: changed
              ? `${gt`What Revoke would stop changed. Check it again.`}\n\n${message(stops, reason)}`
              : message(stops, reason),
            confirmText: gt`Revoke`,
            destructive: true,
            onConfirm,
            onCancel,
          }),
        // Global dialogs, shown even once the sheet closed: a security action is never silent.
        report: (kind, reason) =>
          kind === "failed"
            ? Dialog.alert(gt`Revoke failed.`, reason ?? undefined)
            : Dialog.alert(
                gt`Revoke may not have taken effect`,
                gt`The machine didn't answer. Open the thread's Background work again to see what it can still use.`,
              ),
        visible: () => mounted.current,
        setPending: (next) => {
          if (mounted.current) setPending(next);
        },
      },
      threadId,
      resources,
    );

  return { permitted, pending, start };
}
