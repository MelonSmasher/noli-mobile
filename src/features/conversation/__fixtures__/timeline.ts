/**
 * Contract-typed conversation fixtures for tests only (bundle-policy keeps
 * `__fixtures__` out of the app's import graph). Every `TimelineBody` kind,
 * both `ToolInterruption`s, all seven `InputPrompt` kinds (ForgeApproval
 * history included), a TaskSnapshot, sub-agents with a completion, a
 * streaming draft and a live edit preview.
 */
import type {
  AssistantBlock,
  ForgeApprovalView,
  ForgeResourceHandle,
  RunningTool,
  SubagentInfo,
  TaskSnapshotChange,
  TimelineBody,
  TimelineItem,
} from "@melonsmasher/noli-contracts";
import type { StreamDraft } from "@melonsmasher/noli-presentation/timeline";

import type { ConversationInput } from "../feed/projector";

export const T0 = Date.UTC(2026, 9, 18, 14, 0, 0);
const BINDING = "binding-1";

let sequence = 0;
export function item(
  id: string,
  body: TimelineBody,
  extra: Partial<TimelineItem> = {},
): TimelineItem {
  sequence += 1;
  return {
    id,
    binding_id: BINDING,
    body,
    created_ms: T0 + sequence * 1000,
    entry_id: `entry-${id}`,
    on_path: true,
    turn_id: "turn-1",
    ...extra,
  };
}

export const assistant = (
  blocks: AssistantBlock[],
  extra: Partial<Extract<TimelineBody, { kind: "assistant" }>> = {},
) => ({ kind: "assistant", aborted: false, blocks, model: "claude-sonnet-5", ...extra }) as const;

/** A 1×1 transparent PNG. */
export const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export const MARKDOWN = [
  "## Plan",
  "",
  "Edited **`src/app.ts`** and *one* ~~two~~ files. See [the docs](https://example.com/docs).",
  "",
  "- [x] read the code",
  "- [ ] write tests",
  "",
  "1. first",
  "2. second",
  "",
  "> quoted note",
  "",
  "```ts",
  "const answer: number = 42; // the answer",
  "```",
  "",
  "| File | Lines |",
  "| --- | ---: |",
  "| app.ts | 12 |",
  "",
  "---",
  "",
  "Unsafe: [click](javascript:alert(1)) [data](data:text/html,hi) <script>alert(1)</script> ![remote](https://tracker.example/pixel.png)",
].join("\n");

const account = "019a12a0-0000-7000-8000-000000000001";
const origin = "https://git.example.test";
export const ISSUE: ForgeResourceHandle = {
  origin,
  account,
  repository: { provider: "gitlab", project_id: "172" },
  kind: "issue",
  resource: { type: "gitlab", id: "9012", number: "12" },
  web_url: `${origin}/group/repo/-/issues/12`,
};
export const FORGE_LINK = `noli-forge:resource?handle=${encodeURIComponent(JSON.stringify(ISSUE))}`;

export function forgeView(state: "pending" | "consumed" = "consumed"): ForgeApprovalView {
  const subject = { kind: "thread", thread_id: "thread-1" } as const;
  const principal = {
    kind: "native",
    binding_id: BINDING,
    native_session_id: "native",
    process_generation: 1,
  } as const;
  const repository = { origin, id: { provider: "gitlab", project_id: "172" } } as const;
  return {
    grant_class: null,
    operation: {
      identity: {
        operation_id: "op-7f3a",
        command_id: "command",
        subject,
        owner: principal,
        actor: {
          origin,
          account,
          user_id: "19",
          login: "sam",
          authorization_generation: 1,
          binding_generation: 1,
        },
        context: {
          repository,
          account,
          authorization_generation: 1,
          binding_generation: 1,
          origin_revision: 1,
          ca_policy: null,
        },
        target: ISSUE,
        payload: { kind: "issue", mutation: { action: "add_labels", labels: ["bug"] } },
        payload_digest: "payload",
        precondition: { kind: "create" },
      },
      state: state === "consumed" ? "acknowledged" : "prepared",
      revision: 1,
      created_ms: T0,
      updated_ms: T0,
      evidence: state === "consumed" ? { kind: "labels", values: ["bug"] } : null,
      detail: null,
    },
    approval: {
      binding: {
        operation_id: "op-7f3a",
        digest: "sha256:4be1c0de",
        owner: { server_id: "server", machine_id: "machine", subject, controller: null, principal },
        prepared_revision: 1,
        tier: "operation",
        created_ms: T0,
        expires_ms: T0 + 10 * 60_000,
      },
      state: state === "consumed" ? "consumed" : "pending",
      receipt: null,
      consumed_ms: state === "consumed" ? T0 + 5000 : null,
      authorization: null,
    },
  };
}

export const SNAPSHOT: TaskSnapshotChange = {
  notice: {
    attempt_id: "attempt",
    thread_id: "thread-1",
    sequence: 1,
    snapshot_sequence: 1,
    revision: { updated_ms: 101, content_hash: "a".repeat(16) },
    lifecycle: ["changed"],
  },
  before_revision: { updated_ms: 100, content_hash: "b".repeat(16) },
  fields: [
    {
      field: "title",
      before: "Render the timeline",
      after: "<script>alert(1)</script> Render the timeline",
    },
    { field: "labels", before: ["mobile"], after: ["mobile", "perf"] },
  ],
  before_issue: ISSUE,
  after_issue: ISSUE,
  observed_ms: T0 + 60_000,
};

const SUB_ID = "agent-scout";
export const AGENTS: SubagentInfo[] = [
  {
    id: "main",
    agent: "Noli",
    kind: "main",
    status: "running",
    cost: 0,
    duration_ms: 0,
    tokens: 0,
    tool_count: 4,
  },
  {
    id: SUB_ID,
    agent: "scout",
    kind: "sub",
    parent_id: "main",
    status: "completed",
    state: "idle",
    cost: 0.02,
    duration_ms: 42_000,
    tokens: 1200,
    tool_count: 7,
    created_at: T0 + 9_500,
    task: "Map the timeline code",
  },
];

/** One of every durable row kind, in conversation order. */
export function fixtureItems(): TimelineItem[] {
  sequence = 0;
  return [
    item("p1", {
      kind: "prompt",
      delivery: "prompt",
      state: "sent",
      text: "Render the **timeline** please.",
      images: [{ data: PNG, mime_type: "image/png", name: "sketch.png" }],
    }),
    item(
      "a1",
      assistant([
        { type: "thinking", text: "Looking at the presentation package first." },
        {
          type: "tool_call",
          call_id: "c-read",
          name: "read",
          intent: "Reading the timeline rows",
          arguments: { path: "src/timeline.ts" },
          result: { is_error: false, text: "export function rows() {}" },
        },
        {
          type: "tool_call",
          call_id: "c-edit",
          name: "edit",
          intent: "Editing the feed",
          arguments: {
            input: "[src/feed.ts#ab12]\n@@ -1 +1 @@\n-const old = 1;\n+const next = 2;",
          },
          result: { is_error: false, text: "Applied" },
        },
        {
          type: "tool_call",
          call_id: "c-edit2",
          name: "edit",
          intent: "Editing rows",
          arguments: { perFileDiffPreview: [{ path: "src/rows.ts", diff: "@@ -2 +2 @@\n-a\n+b" }] },
          result: { is_error: false, text: "Applied" },
        },
        {
          type: "tool_call",
          call_id: "c-bash",
          name: "bash",
          intent: "Running tests",
          arguments: { command: "bun test" },
          result: { is_error: true, text: "1 failed" },
        },
        {
          type: "tool_call",
          call_id: "c-todo",
          name: "todo",
          intent: "Updating tasks",
          arguments: {},
          result: { is_error: false, text: "- [x] Read\n- [ ] Render (in progress)\n- [ ] Test" },
        },
        {
          type: "tool_call",
          call_id: "c-task",
          name: "task",
          intent: "Delegating",
          arguments: { agent: "scout" },
          result: {
            is_error: false,
            text: `<task-result id="${SUB_ID}" status="completed">\n<output>\nThe rows live in timeline-rows.ts.\n</output>\n</task-result>`,
          },
        },
      ]),
    ),
    item(
      "a2",
      assistant([
        { type: "text", text: MARKDOWN },
        { type: "text", text: `Tracked in [the issue](${FORGE_LINK}).` },
        { type: "image", data: PNG, mime_type: "image/png" },
      ]),
    ),
    item("p2", { kind: "prompt", delivery: "steer", state: "sent", text: "Also keep the cursor." }),
    item(
      "p3",
      { kind: "prompt", delivery: "follow_up", state: "pending", text: "Then the perf numbers." },
      { entry_id: null },
    ),
    item("p4", {
      kind: "prompt",
      delivery: "prompt",
      state: "failed",
      text: "Retry?",
      error: "429 Too Many Requests: rate limit exceeded, retry after 30s",
    }),
    item("u1", { kind: "user_message", text: "Injected from the queue." }),
    item("r1", {
      kind: "tool_result",
      call_id: "x1",
      tool: "read",
      is_error: true,
      text: "not started",
      interruption: "not_started",
    }),
    item("r2", {
      kind: "tool_result",
      call_id: "x2",
      tool: "grep",
      is_error: true,
      text: "partial output",
      interruption: "started",
    }),
    item("r3", {
      kind: "tool_result",
      call_id: "x3",
      tool: "write",
      is_error: true,
      text: "EACCES",
    }),
    item("b1", { kind: "bash", command: "bun run check", exit_code: 1, output: "error TS2322" }),
    item("k1", {
      kind: "compaction",
      summary: "Earlier: planned the feed.",
      tokens_before: 182_000,
    }),
    item("m1", { kind: "marker", text: "Model changed to claude-opus" }),
    item("s1", { kind: "task_snapshot", change: SNAPSHOT }),
    item("i1", {
      kind: "input",
      request_id: "forge-approval:op-7f3a",
      title: "Approve forge change",
      prompt: { kind: "forge_approval", approval: forgeView() },
      state: "answered",
      answer: null,
    }),
    item("i2", {
      kind: "input",
      request_id: "req-approval",
      title: "Run rm -rf build?",
      prompt: { kind: "approval", detail: "rm -rf build", tool: "bash" },
      state: "answered",
      answer: "Allow",
    }),
    item("i3", {
      kind: "input",
      request_id: "req-select",
      title: "Pick a theme",
      prompt: {
        kind: "select",
        options: [{ label: "Evergruv (Recommended)", description: "Default" }, { label: "Light" }],
      },
      state: "answered",
      answer: "Evergruv (Recommended)",
    }),
    item("i4", {
      kind: "input",
      request_id: "req-ask",
      title: "Questions",
      prompt: {
        kind: "ask",
        questions: [
          {
            id: "q1",
            question: "Ship it?",
            options: [{ label: "Yes" }, { label: "No" }],
            recommended: 0,
          },
        ],
      },
      state: "answered",
      answer: "Yes",
    }),
    item("i5", {
      kind: "input",
      request_id: "req-confirm",
      title: "Continue?",
      prompt: { kind: "confirm", message: "This rewrites history." },
      state: "cancelled",
      answer: null,
    }),
    item("i6", {
      kind: "input",
      request_id: "req-text",
      title: "Name the branch",
      prompt: { kind: "text", placeholder: "branch" },
      state: "expired",
      answer: null,
    }),
    item("i7", {
      kind: "input",
      request_id: "req-editor",
      title: "Edit the message",
      prompt: { kind: "editor", prefill: "draft" },
      state: "live",
      answer: null,
    }),
    item("f1", {
      kind: "attachment",
      attachment_id: "att-1",
      name: "report.pdf",
      size: 482_133,
      caption: "The perf report",
    }),
    item("e1", {
      kind: "turn_ended",
      end: "interrupted",
      retryable: false,
      error: "Interrupted by user",
    }),
    item("e2", {
      kind: "turn_ended",
      end: "failed",
      retryable: true,
      error: "overloaded_error: Overloaded",
    }),
    item("a3", assistant([{ type: "text", text: "Stopped halfway." }], { aborted: true })),
    item("n1", { kind: "unrecognized", native_kind: "hologram" }),
  ];
}

/** A running edit streaming its proposed diff from the server preview. */
export const RUNNING_EDIT: RunningTool = {
  call_id: "c-live-edit",
  name: "edit",
  intent: "Streaming an edit",
  output: "",
  arguments: {
    input: "[src/live.ts#cd34]\n",
    perFileDiffPreview: [
      { path: "src/live.ts", diff: "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n context" },
    ],
  },
};

export function draft(text: string, ended = false): StreamDraft {
  return { messageId: "msg-live", role: "assistant", blocks: [{ kind: "text", text }], ended };
}

export function fixtureInput(overrides: Partial<ConversationInput> = {}): ConversationInput {
  return {
    key: "machine/thread-1",
    items: fixtureItems(),
    runningTools: [],
    drafts: [],
    agents: AGENTS,
    ...overrides,
  };
}

/** `count` alternating prompt/answer items, for long-feed and cooperative-derivation tests. */
export function longItems(count: number): TimelineItem[] {
  sequence = 0;
  return Array.from({ length: count }, (_, index) =>
    index % 2 === 0
      ? item(`lp${index}`, {
          kind: "prompt",
          delivery: "prompt",
          state: "sent",
          text: `Question ${index}`,
        })
      : item(
          `la${index}`,
          assistant([
            {
              type: "tool_call",
              call_id: `lc${index}`,
              name: "read",
              intent: "Reading",
              arguments: { path: `f${index}.ts` },
              result: { is_error: false, text: "ok" },
            },
            { type: "text", text: `Answer ${index} with \`code\` and **bold**.` },
          ]),
        ),
  );
}
