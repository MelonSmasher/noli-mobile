import type {
  ForgeApprovalSubject,
  ForgeApprovalTier,
  ForgeApprovalView,
  ForgeCiJob,
  ForgeCiRun,
  ForgeMutationIdentity,
  ForgeResourceHandle,
} from "@melonsmasher/noli-contracts";

export const REPOSITORY = {
  origin: "https://git.example.com",
  id: { provider: "gitlab" as const, project_id: "42" },
};
export const SUBJECT: ForgeApprovalSubject = { kind: "repository_human", repository: REPOSITORY };
export const NOW = 1_800_000_000_000;

export function handle(
  kind: ForgeResourceHandle["kind"],
  number: string,
  id = `${kind}-${number}`,
): ForgeResourceHandle {
  return {
    origin: REPOSITORY.origin,
    account: "acct-1",
    repository: REPOSITORY.id,
    kind,
    web_url: `https://git.example.com/group/project/-/${kind}s/${number}`,
    resource: { type: "gitlab", id, number },
  };
}

export const ISSUE = handle("issue", "12");
export const REVIEW = handle("review", "15");

export function run(overrides: Partial<ForgeCiRun> = {}): ForgeCiRun {
  return {
    attempt: null,
    latest_attempt: null,
    conclusion: null,
    event: "push",
    git_ref: "main",
    handle: handle("pipeline", "88"),
    name: "pipeline",
    referenced_workflows: [],
    sha: "0123456789abcdef0123456789abcdef01234567",
    status: "running",
    ...overrides,
  };
}

export function job(overrides: Partial<ForgeCiJob> = {}): ForgeCiJob {
  return {
    allow_failure: false,
    handle: handle("job", "7176"),
    name: "test",
    retried: false,
    run: handle("pipeline", "88"),
    status: "running",
    steps: [],
    ...overrides,
  };
}

/** A pending approval of `payload` on `target`, bound at `tier`. */
export function approvalView(
  payload: ForgeMutationIdentity["payload"],
  target: ForgeResourceHandle,
  tier: ForgeApprovalTier,
  overrides: {
    state?: ForgeApprovalView["approval"]["state"];
    operation?: ForgeApprovalView["operation"]["state"];
    expires?: number;
  } = {},
): ForgeApprovalView {
  const owner = {
    server_id: "srv-1",
    machine_id: "mac",
    subject: SUBJECT,
    controller: { controller_id: "phone-1", generation: "g1" },
    principal: { kind: "rpc" as const, session_id: "s1" },
  };
  return {
    grant_class: null,
    approval: {
      binding: {
        operation_id: "op-1",
        digest: "d".repeat(64),
        owner,
        prepared_revision: 3,
        tier,
        created_ms: NOW - 1000,
        expires_ms: overrides.expires ?? NOW + 3_600_000,
      },
      state: overrides.state ?? "pending",
      receipt: null,
      consumed_ms: null,
      authorization: null,
    },
    operation: {
      created_ms: NOW - 1000,
      updated_ms: NOW - 1000,
      revision: 3,
      state: overrides.operation ?? "prepared",
      detail: null,
      evidence: null,
      identity: {
        actor: {
          account: "acct-1",
          authorization_generation: 1,
          login: "sam",
          origin: REPOSITORY.origin,
          user_id: "7",
        },
        command_id: "cmd-1",
        context: {
          account: "acct-1",
          authorization_generation: 1,
          origin_revision: 1,
          repository: REPOSITORY,
        },
        operation_id: "op-1",
        owner: { kind: "rpc", session_id: "s1" },
        payload,
        payload_digest: "p".repeat(64),
        precondition: { kind: "ci" },
        subject: SUBJECT,
        target,
      },
    },
  };
}
