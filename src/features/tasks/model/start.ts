import type {
  ForgeResourceHandle,
  ProjectBranches,
  RemoteBranchPreference,
  Settings,
  TaskAttemptHistory,
  TaskAttemptRole,
  TaskContinueRequest,
  TaskStartRequest,
} from "@melonsmasher/noli-contracts";

/**
 * The base an attempt starts from (desktop `preferredBase`): the saved
 * remote branch, the same branch on this machine's remote, the default
 * branch's remote ref, any remote ref, then the checkout.
 */
export function preferredBase(
  list: ProjectBranches,
  defaultBranch: string | null | undefined,
  saved?: RemoteBranchPreference,
): string | null {
  const remote = list.branches.filter((branch) => branch.remote);
  const exact = saved && remote.find((branch) => branch.reference === saved.reference);
  if (exact) return exact.reference;
  const short = (reference: string) => reference.replace(/^refs\/remotes\/[^/]+\//, "");
  const savedName = saved ? short(saved.reference) : null;
  const equivalent = savedName
    ? remote.filter((branch) => short(branch.reference) === savedName)
    : [];
  if (equivalent.length === 1) return equivalent[0]!.reference;
  return (
    remote.find((branch) => branch.reference === `refs/remotes/origin/${defaultBranch}`)
      ?.reference ??
    remote.find((branch) => branch.reference.endsWith(`/${defaultBranch}`))?.reference ??
    remote[0]?.reference ??
    [list.current, defaultBranch && `refs/heads/${defaultBranch}`].find(
      (reference) => reference && list.branches.some((branch) => branch.reference === reference),
    ) ??
    list.branches[0]?.reference ??
    null
  );
}

/**
 * `tasks.start`: the issue on its owning machine's project, from a full
 * branch ref, with a new thread's defaults (the machine's profile, its own
 * approval mode, Gateway model and thinking).
 */
export function startRequest(
  projectId: string,
  issue: ForgeResourceHandle,
  base: string,
  role: TaskAttemptRole,
  settings: Settings | null,
): TaskStartRequest {
  if (!/^refs\/(?:heads|remotes)\//.test(base)) throw new Error("Choose a branch to start from.");
  return {
    project_id: projectId,
    issue,
    base,
    role,
    settings: {
      approval: "agent_default",
      model: null,
      thinking: null,
      profile: settings?.omp?.default_profile ?? null,
    },
  };
}

/**
 * `tasks.continue` from a stopped attempt: the new attempt starts from the
 * stopped attempt's own branch, so its commits carry over, with the same
 * issue, role and thread settings, linked by a fresh handoff id.
 */
export function continueRequest(
  history: TaskAttemptHistory,
  sourceServerId: string,
  handoffId: string,
): TaskContinueRequest {
  const { attempt } = history;
  return {
    handoff_id: handoffId,
    source_machine_id: sourceServerId,
    source_attempt_id: attempt.association.attempt_id,
    start: {
      project_id: attempt.association.project_id,
      issue: attempt.association.issue,
      base: attempt.branch.startsWith("refs/") ? attempt.branch : `refs/heads/${attempt.branch}`,
      role: attempt.role,
      settings: attempt.settings,
    },
  };
}
