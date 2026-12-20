import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@noli/client-runtime/errors";
import { dockerResourceName } from "@noli/client-runtime/docker/stack-map";
import { dockerContainerStats } from "@noli/client-runtime/docker/stats";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@noli/client-runtime/state/runtime";
import type { DockerContainerState, DockerLane, EnvironmentId, ThreadId } from "@noli/contracts";
import { formatBytes } from "@noli/shared/formatBytes";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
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
import { threadDockerContainers, type ThreadDockerSignals } from "./thread-docker";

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
