import type {
  ForgeCiDataResponse,
  ForgeCiJob,
  ForgeCiLogWindow,
  ForgeCiRun,
} from "@melonsmasher/noli-contracts";
import { approvalText } from "@melonsmasher/noli-presentation/forge";
import type { StaticScreenProps } from "@react-navigation/native";
import { useMemo, useState } from "react";
import { View } from "react-native";

import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { EmptyState } from "../../../ui/EmptyState";
import { SPACE } from "../../../ui/metrics";
import { Notice } from "../../../ui/Notice";
import { useCachedRead, useProjectSession, useTasksClient, type ReadySession } from "../hooks";
import { CI_DISCLAIMER, CI_LOG_WINDOW, ciDataAvailability, ciStatus, inertLog } from "../model/ci";
import { jobParam, runParam, type CiLogParams } from "../routes";
import {
  ErrorNotice,
  Freshness,
  Panel,
  SessionGate,
  StatusRow,
  TasksList,
  TasksScroll,
  type TasksRow,
} from "../ui";

/**
 * A job's log: the last 256 KiB, then earlier windows on request, as
 * escaped monospace text under the untrusted-content disclaimer, and its
 * test report summary. Escape sequences and markup are never interpreted.
 */
export function CiLogScreen({ route }: StaticScreenProps<CiLogParams>) {
  const { machine, project } = route.params;
  const session = useProjectSession(machine, project);
  const run = useMemo(() => runParam(route.params.run), [route.params.run]);
  const job = useMemo(() => jobParam(route.params.job), [route.params.job]);
  return (
    <SessionGate
      machine={machine}
      session={session}
      subject="this job's log"
      testID="taskCiLog.screen"
    >
      {(ready) =>
        run && job ? (
          <Log session={ready} run={run} job={job} />
        ) : (
          <TasksScroll centred testID="taskCiLog.screen">
            <EmptyState
              title="Open the job from its CI"
              detail="This link doesn't say which job's log to read."
              testID="taskCiLog.missing"
            />
          </TasksScroll>
        )
      }
    </SessionGate>
  );
}

function Log({
  session,
  run,
  job,
}: {
  readonly session: ReadySession;
  readonly run: ForgeCiRun;
  readonly job: ForgeCiJob;
}) {
  const client = useTasksClient();
  const machineId = session.server.machineId;
  const [window, setWindow] = useState<ForgeCiLogWindow>({ type: "tail", length: CI_LOG_WINDOW });
  const selection = {
    sha: run.sha,
    run: run.handle,
    job: job.handle,
    attempt: run.attempt ?? null,
  };
  const key = JSON.stringify(selection);
  const log = useCachedRead<ForgeCiDataResponse>(
    machineId,
    `tasks/ci-log/${key}/${JSON.stringify(window)}`,
    () =>
      client.read(machineId, {
        command: "forge.ci_data",
        owner: session.owner,
        request: { selection, action: { type: "log", window } },
      }),
    { online: session.online, persist: false },
  );
  const reports = useCachedRead<ForgeCiDataResponse>(
    machineId,
    `tasks/ci-reports/${key}`,
    () =>
      client.read(machineId, {
        command: "forge.ci_data",
        owner: session.owner,
        request: { selection, action: { type: "reports" } },
      }),
    { online: session.online, persist: false },
  );
  const data = log.value?.data.type === "log" ? log.value.data.data : null;
  const report = reports.value?.data.type === "reports" ? reports.value.data.data : null;
  const unavailable = data ? ciDataAvailability(data.availability) : null;
  const earlier = data && data.offset > 0 ? Math.max(0, data.offset - CI_LOG_WINDOW) : null;
  const status = ciStatus(job.status, job.conclusion);
  const failed: TasksRow[] = (report?.items ?? [])
    .filter((item) => item.outcome === "failed")
    .slice(0, 50)
    .map((item, index) => ({
      key: `${item.suite ?? ""}:${item.name}:${index}`,
      render: () => (
        <View style={{ padding: SPACE.md, gap: SPACE.xxs }}>
          <AppText variant="footnote" weight="semibold">
            {approvalText(`${item.suite ? `${item.suite} / ` : ""}${item.name}`)}
          </AppText>
          {item.message ? (
            <AppText variant="caption" mono selectable>
              {inertLog(item.message)}
            </AppText>
          ) : null}
        </View>
      ),
    }));
  return (
    <TasksList
      refreshing={log.loading}
      onRefresh={session.online ? () => (log.refresh(), reports.refresh()) : undefined}
      parts={[
        {
          key: "job",
          rows: [
            {
              key: "status",
              render: () => (
                <StatusRow
                  label={approvalText(job.name)}
                  status={status}
                  testID="taskCiLog.status"
                />
              ),
            },
          ],
        },
        {
          key: "notices",
          render: () => (
            <View style={{ gap: SPACE.lg }}>
              <Freshness live={log.live} savedMs={log.savedMs} />
              <Notice
                tone="warn"
                title="Untrusted output"
                detail={CI_DISCLAIMER}
                testID="taskCiLog.disclaimer"
              />
              <ErrorNotice error={log.error} testID="taskCiLog.error" />
              {unavailable ? (
                <Notice
                  tone="info"
                  title="Log"
                  detail={unavailable}
                  testID="taskCiLog.availability"
                />
              ) : null}
            </View>
          ),
        },
        data
          ? {
              key: "log",
              render: () => (
                <Panel testID="taskCiLog.log">
                  <AppText variant="caption" tone="muted">
                    {`Bytes ${data.offset}–${data.offset + data.bytes}${data.total != null ? ` of ${data.total}` : ""}${data.truncated ? ", truncated" : ""}. ${approvalText(data.redaction)}`}
                  </AppText>
                  {earlier !== null ? (
                    <Button
                      label="Earlier output"
                      tone="neutral"
                      disabled={!session.online || log.loading}
                      onPress={() =>
                        setWindow({
                          type: "range",
                          offset: earlier,
                          length: Math.min(CI_LOG_WINDOW, data.offset),
                        })
                      }
                      testID="taskCiLog.earlier"
                    />
                  ) : null}
                  <AppText variant="caption" mono selectable testID="taskCiLog.text">
                    {inertLog(data.text) || "No output."}
                  </AppText>
                  {window.type === "range" ? (
                    <Button
                      label="Latest output"
                      tone="neutral"
                      onPress={() => setWindow({ type: "tail", length: CI_LOG_WINDOW })}
                      testID="taskCiLog.latest"
                    />
                  ) : null}
                </Panel>
              ),
            }
          : null,
        report
          ? {
              key: "reports",
              title: "Test reports",
              testID: "taskCiLog.reports",
              rows: [
                {
                  key: "summary",
                  render: () => (
                    <StatusRow
                      label={approvalText(report.source)}
                      status={
                        report.passed === true
                          ? { kind: "done", label: "Passed" }
                          : report.passed === false
                            ? { kind: "failed", label: "Failed" }
                            : { kind: "unknown", label: "No complete evidence" }
                      }
                    />
                  ),
                },
                ...failed,
              ],
            }
          : null,
      ]}
      testID="taskCiLog.screen"
    />
  );
}
