import type {
  AssistantBlock,
  RunningTool,
  TimelineBody,
  TimelineItem,
} from "@melonsmasher/noli-contracts";

/**
 * The T3 timeline spec's showcase conversation,
 * for the stress screen's `scene=showcase` in development and preview builds
 * only: the four turns the spec renders in T3 Code and Noli desktop, so
 * phone captures sit beside them. A finished turn with reads, a search, a
 * failed and a passing command, an edit of two files and the answer; a turn
 * steered mid-run; a failed run; and, with `live`, the active turn running a
 * command under a thought (`running`) or only thinking (`thinking`).
 */
export type ShowcaseLive = "running" | "thinking";

const T = Date.UTC(2026, 9, 22, 9, 0);

function item(id: string, turn: string, body: TimelineBody, seconds: number): TimelineItem {
  return {
    id,
    binding_id: "binding-showcase",
    body,
    created_ms: T + seconds * 1000,
    entry_id: id,
    on_path: true,
    turn_id: turn,
  };
}

function tool(
  callId: string,
  name: string,
  args: unknown,
  intent: string | null,
  text: string | null,
  isError = false,
): AssistantBlock {
  return {
    type: "tool_call",
    call_id: callId,
    name,
    arguments: args,
    ...(intent ? { intent } : {}),
    result: text === null ? null : { text, is_error: isError },
  } as AssistantBlock;
}

const assistant = (blocks: AssistantBlock[], model: string | null = null): TimelineBody => ({
  kind: "assistant",
  aborted: false,
  error: null,
  model,
  blocks,
});

const prompt = (text: string): TimelineBody => ({
  kind: "prompt",
  text,
  state: "sent",
  delivery: "prompt",
});

const ended = (end: "completed" | "failed", error: string | null = null): TimelineBody => ({
  kind: "turn_ended",
  end,
  error,
  retryable: error !== null,
});

const FINAL =
  'Fixed the flaky login test.\n\n- The test waited on a fixed `200ms` timer; it now awaits the session cookie.\n- `docs/testing.md` describes the new helper.\n\n```ts\nawait waitForCookie(page, "session");\n```';

/** The live command of `live=running`, as the server reports it while it runs. */
export const SHOWCASE_RUNNING: RunningTool = {
  call_id: "d-bash",
  name: "bash",
  intent: "Running the suite",
  arguments: { command: "bun test" },
  output: "",
};

/** The showcase's items; with `live`, an active turn whose prompt went out 63 s before `now`. */
export function showcaseItems(live: ShowcaseLive | null, now = Date.now()): TimelineItem[] {
  const items = [
    item("a-prompt", "turn-a", prompt("Fix the flaky login test and update the testing docs."), 0),
    item(
      "a-1",
      "turn-a",
      assistant([
        {
          type: "thinking",
          text: "**Locating the test**\n\nThe login test is in e2e/login.spec.ts. I should read it and the helper first.",
        },
        { type: "text", text: "I'll read the test and its helpers first." },
        tool("a-read1", "read", { path: "e2e/login.spec.ts" }, null, "…"),
        tool("a-read2", "read", { path: "e2e/helpers/session.ts" }, null, "…"),
        tool("a-read3", "read", { path: "docs/testing.md" }, null, "…"),
      ]),
      4,
    ),
    item(
      "a-2",
      "turn-a",
      assistant([
        tool(
          "a-grep",
          "grep",
          { pattern: "setTimeout\\(", path: "e2e" },
          "Searching for fixed timers",
          "e2e/login.spec.ts:42",
        ),
        tool(
          "a-bash1",
          "bash",
          { command: "bun test e2e/login.spec.ts --repeat 20" },
          "Reproducing the flake",
          "3 fail / 20\nexit code 1",
          true,
        ),
      ]),
      30,
    ),
    item(
      "a-3",
      "turn-a",
      assistant([
        {
          type: "thinking",
          text: "The failure is a race on the cookie. Replace the timer with a wait.",
        },
        tool(
          "a-edit",
          "edit",
          {
            perFileDiffPreview: [
              {
                path: "e2e/login.spec.ts",
                diff: '@@ -40,3 +40,3 @@\n-  await page.waitForTimeout(200);\n+  await waitForCookie(page, "session");',
              },
              {
                path: "docs/testing.md",
                diff: "@@ -12 +12,2 @@\n-Use fixed waits.\n+Use waitForCookie for session state.\n+Never use fixed timers.",
              },
            ],
          },
          "Replacing the fixed timer",
          "Applied",
        ),
      ]),
      70,
    ),
    item(
      "a-4",
      "turn-a",
      assistant([
        tool(
          "a-bash2",
          "bash",
          { command: "bun test e2e/login.spec.ts --repeat 50" },
          "Running the test 50 times",
          "50 pass",
        ),
        tool("a-bash3", "bash", { command: "git diff --stat" }, null, " 2 files changed"),
      ]),
      140,
    ),
    item(
      "a-5",
      "turn-a",
      assistant([{ type: "text", text: FINAL }], "anthropic/claude-sonnet-4"),
      190,
    ),
    item("a-end", "turn-a", ended("completed"), 191),
    // A turn steered mid-run by a native message: it continues, it doesn't start over.
    item("b-prompt", "turn-b", { kind: "user_message", text: "Now run the whole suite." }, 300),
    item(
      "b-1",
      "turn-b",
      assistant([
        tool("b-bash1", "bash", { command: "bun test" }, "Running the whole suite", null),
      ]),
      304,
    ),
    item(
      "b-steer",
      "turn-b",
      { kind: "user_message", text: "Skip the e2e tests, they need a browser." },
      330,
    ),
    item(
      "b-2",
      "turn-b",
      assistant([
        { type: "thinking", text: "Rerun without e2e." },
        tool(
          "b-bash2",
          "bash",
          { command: "bun test --exclude e2e" },
          "Running the unit tests",
          "412 pass",
        ),
      ]),
      334,
    ),
    item(
      "b-3",
      "turn-b",
      assistant(
        [{ type: "text", text: "All 412 unit tests pass with e2e excluded." }],
        "anthropic/claude-sonnet-4",
      ),
      380,
    ),
    item("b-end", "turn-b", ended("completed"), 381),
    // A failed run stays open.
    item("c-prompt", "turn-c", prompt("Deploy the branch to staging."), 500),
    item(
      "c-1",
      "turn-c",
      assistant([
        tool(
          "c-bash",
          "bash",
          { command: "./deploy.sh staging" },
          "Deploying to staging",
          "error: permission denied (publickey)\nexit code 255",
          true,
        ),
      ]),
      505,
    ),
    item(
      "c-end",
      "turn-c",
      ended("failed", "The provider returned 529: overloaded. Try again in a minute."),
      520,
    ),
  ];
  if (!live) return items;
  const thought: AssistantBlock = {
    type: "thinking",
    text: "**Launching reviewers**\n\nStart two reviewers, then run the suite while they work.",
  };
  // The active turn started a minute ago, so its header reads `Working for 1m 3s` as T3's does.
  const started = Math.round((now - T) / 1000) - 63;
  return [
    ...items,
    item("d-prompt", "turn-d", prompt("Get two reviewers on the branch, then push it."), started),
    item(
      "d-1",
      "turn-d",
      assistant(
        live === "running"
          ? [
              thought,
              tool(
                SHOWCASE_RUNNING.call_id,
                "bash",
                SHOWCASE_RUNNING.arguments,
                SHOWCASE_RUNNING.intent ?? null,
                null,
              ),
            ]
          : [thought],
      ),
      started + 6,
    ),
  ];
}
