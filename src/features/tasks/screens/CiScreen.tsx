import type {
  ForgeCiAction,
  ForgeCiActionsResponse,
  ForgeCiInputValue,
  ForgeCiJob,
  ForgeCiResponse,
  ForgeCiRun,
} from "@melonsmasher/noli-contracts";
import { approvalText } from "@melonsmasher/noli-presentation/forge";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useMemo, useState } from "react";
import { View } from "react-native";

import type { UiErrorLike } from "../../../data";
import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { EmptyState } from "../../../ui/EmptyState";
import { Icon } from "../../../ui/Icon";
import { ListRow } from "../../../ui/ListRow";
import { SPACE } from "../../../ui/metrics";
import { Notice } from "../../../ui/Notice";
import { useTheme } from "../../../ui/theme";
import { failureOf } from "../client";
import { useCachedRead, useProjectSession, useTasksClient, type ReadySession } from "../hooks";
import {
  ciControls,
  ciEvidence,
  ciStatus,
  ciTriggerTarget,
  isExactSha,
  requirementMet,
  type CiControl,
} from "../model/ci";
import { ciProposal, inRepository, repositoryTarget } from "../model/proposals";
import { operationPhrase, reference } from "../model/wording";
import { handleParam, type CiParams } from "../routes";
import {
  ErrorNotice,
  Freshness,
  Panel,
  SessionGate,
  StatusRow,
  TasksList,
  TasksScroll,
  type TasksPart,
  type TasksRow,
  type TasksSection,
} from "../ui";
import { usePrepare } from "../usePrepare";
import { sameValue } from "../model/equal";

/**
 * CI for one exact commit (desktop `ForgeCiExplorer`): runs and jobs with
 * one status glyph each, their logs, and the CI writes desktop offers:
 * retry, cancel (destructive), manual play and environment approval
 * (highest), and starting a workflow or pipeline within the machine's input
 * policy. Pull to refresh; nothing polls.
 */
export function CiScreen({ route }: StaticScreenProps<CiParams>) {
  const { machine, project, sha } = route.params;
  const session = useProjectSession(machine, project);
  return (
    <SessionGate
      machine={machine}
      session={session}
      subject="this commit's CI"
      testID="taskCi.screen"
    >
      {(ready) =>
        isExactSha(sha) ? (
          <Ci session={ready} params={route.params} />
        ) : (
          <TasksScroll centred testID="taskCi.screen">
            <EmptyState
              title="Not an exact commit"
              detail="CI is read for a full 40 or 64 character commit hash."
              testID="taskCi.badSha"
            />
          </TasksScroll>
        )
      }
    </SessionGate>
  );
}

function Ci({ session, params }: { readonly session: ReadySession; readonly params: CiParams }) {
  const client = useTasksClient();
  const navigation = useNavigation();
  const machineId = session.server.machineId;
  const review = useMemo(() => handleParam(params.review), [params.review]);
  // A review's CI is the server's pick (its current pipeline, which for a GitLab
  // merge-request or merged-result pipeline has another ref and commit than the
  // source branch); only a plain commit is read by its SHA and ref. Starting CI
  // still targets the source commit and branch (`params`).
  const selection = useMemo(
    () =>
      review
        ? { sha: null, git_ref: null, review, run: null, attempt: null }
        : { sha: params.sha, git_ref: params.ref ?? null, review: null, run: null, attempt: null },
    [params.sha, params.ref, review],
  );
  const ci = useCachedRead<ForgeCiResponse>(
    machineId,
    `tasks/ci/${JSON.stringify(session.owner)}/${JSON.stringify(selection)}`,
    () =>
      client.read(machineId, {
        command: "forge.ci",
        owner: session.owner,
        request: { include_retried: false, offline: false, selection },
      }),
    { online: session.online },
  );
  const { prepare, busy, error, unresolved } = usePrepare(machineId, session.subject);
  const observation = ci.value?.observation ?? null;
  const freshness = ci.value?.freshness ?? {
    state: "stale" as const,
    checked_ms: 0,
    reason: "not_revalidated" as const,
  };
  // Only answers for this repository and acting account are acted on.
  const runs = (observation?.runs ?? []).filter((run) =>
    inRepository(run.handle, session.repository, session.context.account),
  );
  const propose = (action: ForgeCiAction) =>
    void prepare(ciProposal(action, repositoryTarget(session.identity, session.context.account)));
  const actions = useCiActions({
    session,
    sha: params.sha,
    run: observation
      ? (observation.selected_run ??
        (review ? null : (runs.find((entry) => entry.sha === params.sha) ?? null)))
      : null,
    selectionRef: params.ref ?? null,
    busy,
    onPropose: propose,
  });
  const evidence = observation ? ciEvidence(observation, runs.length) : null;

  return (
    <TasksList
      refreshing={ci.loading}
      onRefresh={session.online ? ci.refresh : undefined}
      header={
        <>
          <View style={{ gap: SPACE.xxs }}>
            <AppText variant="headline" weight="heavy" accessibilityRole="header">
              CI
            </AppText>
            <AppText variant="footnote" tone="muted" mono selectable>
              {params.sha}
            </AppText>
            <Freshness
              live={ci.live}
              savedMs={ci.savedMs}
              forge={ci.value?.freshness}
              testID="taskCi.freshness"
            />
          </View>
          <ErrorNotice error={ci.error} testID="taskCi.error" />
          {observation && !observation.complete ? (
            <Notice
              tone="info"
              title="Partial results"
              detail="The forge didn't report everything for this commit. Missing results don't mean passing."
            />
          ) : null}
          {observation?.limitations.map((limitation) => (
            <Notice
              key={limitation}
              tone="info"
              title="Limitation"
              detail={approvalText(limitation)}
            />
          ))}
        </>
      }
      parts={[
        ...runs.map((run) =>
          runSection({
            run,
            jobs: (observation?.jobs ?? []).filter((job) =>
              sameValue(job.run.resource, run.handle.resource),
            ),
            controls: (job) => ciControls(run, job, freshness),
            online: session.online,
            busy,
            onPropose: propose,
            onJob: (job) =>
              navigation.navigate("TaskCiLog", {
                machine: machineId,
                project: session.project.id,
                sha: run.sha,
                run: JSON.stringify(run),
                job: JSON.stringify(job),
              }),
          }),
        ),
        observation && observation.checks.length
          ? {
              key: "checks",
              title: "Checks and statuses",
              testID: "taskCi.checks",
              rows: observation.checks.map((check) => ({
                key: `${check.kind}:${check.id}`,
                render: () => (
                  <StatusRow
                    label={`${approvalText(check.name)}${check.required ? " (required)" : ""}`}
                    status={ciStatus(check.status, check.conclusion)}
                    testID={`taskCi.check.${check.id}`}
                  />
                ),
              })),
            }
          : null,
        observation && observation.suites.length
          ? {
              key: "suites",
              title: "Check suites",
              testID: "taskCi.suites",
              rows: observation.suites.map((suite) => ({
                key: suite.id,
                render: () => (
                  <StatusRow
                    label={approvalText(suite.app_name ?? suite.id)}
                    status={ciStatus(suite.status, suite.conclusion)}
                  />
                ),
              })),
            }
          : null,
        observation
          ? {
              key: "required",
              title: "Required to merge",
              testID: "taskCi.required",
              rows: !observation.requirements.complete
                ? [
                    {
                      key: "unknown",
                      render: () => (
                        <ListRow
                          label="Unknown"
                          description="The forge didn't say everything that's required. Missing evidence isn't passing."
                        />
                      ),
                    },
                  ]
                : observation.requirements.checks.length
                  ? observation.requirements.checks.map((required) => ({
                      key: `${required.kind ?? ""}:${required.name}`,
                      render: () => {
                        const seen = observation.checks.find((check) =>
                          requirementMet(required, check),
                        );
                        return (
                          <StatusRow
                            label={approvalText(required.name)}
                            status={
                              seen
                                ? ciStatus(seen.status, seen.conclusion)
                                : { kind: "unknown", label: "Not reported" }
                            }
                          />
                        );
                      },
                    }))
                  : [{ key: "none", render: () => <ListRow label="No required checks" /> }],
            }
          : null,
        evidence === "checks"
          ? {
              key: "noRuns",
              render: () => (
                <AppText variant="footnote" tone="muted" testID="taskCi.noRuns">
                  No pipeline or workflow runs for this commit, only the checks above.
                </AppText>
              ),
            }
          : null,
        evidence === "none"
          ? {
              key: "empty",
              render: () => (
                <EmptyState
                  title="No CI evidence for this commit"
                  detail="The forge reports no runs, checks or statuses for it yet."
                  testID="taskCi.empty"
                />
              ),
            }
          : null,
        ...(observation ? actions : []),
        error
          ? {
              key: "write.error",
              render: () => (
                <ErrorNotice error={error} title="Not prepared" testID="taskCi.write.error" />
              ),
            }
          : null,
        unresolved
          ? {
              key: "unresolved",
              render: () => (
                <Notice
                  tone="warn"
                  title="The answer was lost"
                  detail="Check the approval queue before preparing it again."
                />
              ),
            }
          : null,
      ]}
      testID="taskCi.screen"
    />
  );
}

/** One run as a section: its status, its controls, then each job and the job's controls as rows. */
function runSection({
  run,
  jobs,
  controls,
  online,
  busy,
  onPropose,
  onJob,
}: {
  readonly run: ForgeCiRun;
  readonly jobs: readonly ForgeCiJob[];
  readonly controls: (job?: ForgeCiJob) => CiControl[];
  readonly online: boolean;
  readonly busy: boolean;
  readonly onPropose: (action: ForgeCiAction) => void;
  readonly onJob: (job: ForgeCiJob) => void;
}): TasksSection {
  const id = JSON.stringify(run.handle.resource);
  const rows: TasksRow[] = [
    {
      key: "status",
      render: () => (
        <StatusRow
          label={`${run.event} on ${run.git_ref}`}
          status={ciStatus(run.status, run.conclusion)}
        />
      ),
    },
    ...controls().map((control) => ({
      key: `control:${control.label}`,
      render: () => (
        <ListRow
          label={control.label}
          description={operationPhrase({ kind: "ci", action: control.action }, run.handle)}
          disabled={!online || busy}
          onPress={() => onPropose(control.action)}
          testID={`taskCi.control.${control.action.action}`}
        />
      ),
    })),
  ];
  for (const job of jobs) {
    const jobId = JSON.stringify(job.handle.resource);
    rows.push({
      key: jobId,
      render: () => {
        const status = ciStatus(job.status, job.conclusion);
        return (
          <StatusRow
            label={`${job.stage ? `${approvalText(job.stage)} · ` : ""}${approvalText(job.name)}`}
            status={status}
            description={
              job.failure_reason
                ? `${status.label} · ${approvalText(job.failure_reason)}`
                : undefined
            }
            onPress={() => onJob(job)}
            testID={`taskCi.job.${approvalText(job.name)}`}
          />
        );
      },
    });
    for (const control of controls(job)) {
      rows.push({
        key: `${jobId}:${control.label}`,
        render: () => (
          <ListRow
            label={control.label}
            description={operationPhrase({ kind: "ci", action: control.action }, job.handle)}
            disabled={!online || busy}
            onPress={() => onPropose(control.action)}
            testID={`taskCi.jobControl.${approvalText(job.name)}.${control.action.action}`}
          />
        ),
      });
    }
  }
  return {
    key: `run:${id}`,
    title: `${approvalText(run.name)} · ${reference(run.handle)}`,
    testID: `taskCi.run.${run.handle.resource.type === "github" || run.handle.resource.type === "gitlab" ? run.handle.resource.id : "run"}`,
    rows,
  };
}

/**
 * Environment approvals and starting CI, from `forge.ci_actions inspect`:
 * only the inputs and values the machine's CI input policy permits.
 */
function useCiActions({
  session,
  sha: selected,
  run,
  selectionRef,
  busy,
  onPropose,
}: {
  readonly session: ReadySession;
  /** The commit the screen is for; triggers start here even with no runs. */
  readonly sha: string;
  /** A run of it, for environment approvals only. */
  readonly run: ForgeCiRun | null;
  readonly selectionRef: string | null;
  readonly busy: boolean;
  readonly onPropose: (action: ForgeCiAction) => void;
}): (TasksPart | null)[] {
  const client = useTasksClient();
  const { colors } = useTheme();
  const machineId = session.server.machineId;
  const [options, setOptions] = useState<ForgeCiActionsResponse | null>(null);
  const [workflow, setWorkflow] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<UiErrorLike | null>(null);
  const github = session.repository.id.provider === "github";
  const { sha, gitRef } = ciTriggerTarget(selected, selectionRef, run);
  const inspect = async (workflowId: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const result = await client.read(machineId, {
        command: "forge.ci_actions",
        owner: session.owner,
        request: {
          op: "inspect",
          // A run is inspected at its own commit and ref (a merge-request or
          // merged-result pipeline differs from the source); triggers still
          // start at `sha` and `gitRef`.
          selection: run
            ? {
                sha: run.sha,
                git_ref: run.git_ref,
                review: null,
                run: run.handle,
                attempt: run.attempt ?? null,
              }
            : { sha, git_ref: gitRef, review: null, run: null, attempt: null },
          workflow_id: workflowId,
        },
      });
      if (!inRepository(result.target, session.repository, session.context.account)) {
        throw new Error("CI actions came back for another repository or account. Refresh.");
      }
      setOptions(result);
      setWorkflow(workflowId);
      setValues({});
    } catch (cause) {
      setError(failureOf(cause));
    } finally {
      setLoading(false);
    }
  };
  if (!options) {
    return [
      {
        key: "inspect",
        render: () => (
          <View style={{ gap: SPACE.xs }}>
            <Button
              label="Approvals and starting CI"
              tone="neutral"
              disabled={!session.online || loading}
              busy={loading}
              onPress={() => void inspect(null)}
              testID="taskCi.inspect"
            />
            <ErrorNotice error={error} />
          </View>
        ),
      },
    ];
  }
  const fields = github
    ? (options.workflow?.inputs ?? []).map((input) => ({
        name: input.name,
        required: input.required,
        choices: input.permitted_values,
      }))
    : Object.entries(options.policy.pipeline_variables).map(([name, choices]) => ({
        name,
        required: false,
        choices: choices ?? [],
      }));
  const inputs = github ? [] : (options.pipeline_inputs ?? []);
  const ready =
    !!sha &&
    !!gitRef &&
    (!github || !!options.workflow) &&
    fields.every((field) => !field.required || values[field.name]) &&
    inputs.every((input) => !input.required || values[`input:${input.name}`]);
  const chosen = (prefix: string, names: readonly string[]) =>
    Object.fromEntries(
      names
        .filter((name) => values[`${prefix}${name}`])
        .map((name) => [name, values[`${prefix}${name}`]!]),
    );
  const trigger = () => {
    if (!ready || !sha || !gitRef) return;
    if (github && options.workflow) {
      onPropose({
        action: "trigger_workflow",
        workflow_id: options.workflow.id,
        git_ref: options.workflow.git_ref,
        sha: options.workflow.sha,
        declaration_sha: options.workflow.declaration_sha,
        inputs: chosen(
          "",
          fields.map((field) => field.name),
        ),
      });
      return;
    }
    const typed: Record<string, ForgeCiInputValue> = {};
    for (const input of inputs) {
      const value = values[`input:${input.name}`];
      if (!value) continue;
      if (input.input_type.kind === "boolean") typed[input.name] = value === "true";
      else if (input.input_type.kind === "number" || input.input_type.kind === "array") {
        // Permitted values are the policy's own JSON literals.
        let parsed: unknown;
        try {
          parsed = JSON.parse(value);
        } catch {
          parsed = undefined;
        }
        if (
          typeof parsed === "number" &&
          input.input_type.kind === "number" &&
          Number.isFinite(parsed)
        ) {
          typed[input.name] = parsed;
        } else if (Array.isArray(parsed) && input.input_type.kind === "array") {
          typed[input.name] = parsed;
        } else {
          setError({
            class: "input",
            code: "tasks.ci_input",
            message: `${input.name} needs a valid ${input.input_type.kind}.`,
          });
          return;
        }
      } else typed[input.name] = value;
    }
    onPropose({
      action: "trigger_pipeline",
      git_ref: gitRef,
      sha,
      variables: chosen(
        "",
        fields.map((field) => field.name),
      ),
      inputs: typed,
      trigger: { kind: "api" },
    });
  };
  const choice = (key: string, value: string) => (
    <ListRow
      key={`${key}=${value}`}
      label={approvalText(value)}
      onPress={() => setValues({ ...values, [key]: values[key] === value ? "" : value })}
      accessory={
        values[key] === value ? <Icon name="check" color={colors.accent} size={16} /> : <View />
      }
    />
  );
  return [
    run && options.environments.length
      ? {
          key: "environments",
          title: "Deployments waiting",
          testID: "taskCi.environments",
          rows: options.environments.map((environment) => ({
            key: `${environment.environment_id}:${environment.deployment_id ?? ""}`,
            render: () => (
              <ListRow
                label={`Approve the deployment to ${approvalText(environment.name)}`}
                description={
                  environment.can_approve === false
                    ? "This account can't approve it."
                    : "Highest approval tier"
                }
                disabled={!session.online || busy || environment.can_approve === false}
                onPress={() =>
                  onPropose({
                    action: "approve_environment",
                    run,
                    environment_id: environment.environment_id,
                    deployment_id: environment.deployment_id ?? null,
                  })
                }
                testID={`taskCi.environment.${environment.environment_id}`}
              />
            ),
          })),
        }
      : null,
    {
      key: "trigger",
      render: () => (
        <Panel title={github ? "Start a workflow" : "Start a pipeline"} testID="taskCi.trigger">
          {!sha || !gitRef ? (
            <AppText variant="footnote" tone="muted">
              Open CI from a review or branch to start it on that commit.
            </AppText>
          ) : null}
          {github
            ? options.workflows.map((entry) => (
                <ListRow
                  key={entry.id}
                  label={approvalText(entry.name)}
                  onPress={() => void inspect(entry.id)}
                  accessory={
                    workflow === entry.id ? (
                      <Icon name="check" color={colors.accent} size={16} />
                    ) : (
                      <View />
                    )
                  }
                />
              ))
            : null}
          {fields.map((field) => (
            <View key={field.name} style={{ gap: SPACE.xxs }}>
              <AppText
                variant="caption"
                tone="muted"
              >{`${approvalText(field.name)}${field.required ? " (required)" : ""}`}</AppText>
              {field.choices.length ? (
                field.choices.map((value) => choice(field.name, value))
              ) : (
                <AppText variant="caption" tone="muted">
                  No values are permitted for it; it keeps its default.
                </AppText>
              )}
            </View>
          ))}
          {inputs.map((input) => (
            <View key={`input:${input.name}`} style={{ gap: SPACE.xxs }}>
              <AppText
                variant="caption"
                tone="muted"
              >{`Input ${approvalText(input.name)}${input.required ? " (required)" : ""}`}</AppText>
              {input.permitted_values.map((value) => choice(`input:${input.name}`, value))}
            </View>
          ))}
          <Button
            label="Request approval"
            disabled={!session.online || busy || !ready}
            onPress={trigger}
            testID="taskCi.trigger.submit"
          />
          <AppText variant="caption" tone="muted">
            Permitted inputs are managed on desktop.
          </AppText>
          <ErrorNotice error={error} />
        </Panel>
      ),
    },
    ...options.limitations.map((limitation) => ({
      key: `limitation:${limitation}`,
      render: () => <Notice tone="info" title="Limitation" detail={approvalText(limitation)} />,
    })),
  ];
}
