import type { SubagentInfo, TimelineItem } from "@melonsmasher/noli-contracts";
import type { WakeStatus } from "@melonsmasher/noli-presentation/timeline";

/** A sub-agent's completion as the native harness reported it in the parent transcript. */
export interface ChildCompletion {
  readonly id: string;
  readonly status: "completed" | "failed" | "aborted";
  readonly report: string | null;
  readonly createdMs: number;
  readonly sourceId: string;
}

/** The wake row a completion puts in the parent's feed (presentation SubagentRow.notification). */
export interface SubagentNotification {
  agent: SubagentInfo;
  createdMs: number;
  /** How the run ended; the card words it (presentation SUBAGENT_STATUS). */
  status: WakeStatus;
  sourceId?: string;
  report?: string;
}

const COMPLETION_TOOLS: Record<string, true> = {
  task: true,
  wait: true,
  wait_for_completion: true,
};
const cached = new WeakMap<readonly TimelineItem[], ChildCompletion[]>();
const toolName = (name: string) => name.split(/[.:/]/).at(-1)!;

/**
 * Native `<task-result>` envelopes, read only from task/wait tool results and
 * markers (desktop `child-notifications.ts`). User messages and assistant
 * prose are never inspected, so lookalike text cannot fake a completion.
 * Immutable transcripts are scanned once.
 */
export function childCompletions(items: readonly TimelineItem[]): ChildCompletion[] {
  const hit = cached.get(items);
  if (hit) return hit;
  const completions: ChildCompletion[] = [];
  for (const item of items) {
    const body = item.body;
    const texts =
      body.kind === "tool_result" && Object.hasOwn(COMPLETION_TOOLS, toolName(body.tool))
        ? [{ text: body.text, sourceId: item.id }]
        : body.kind === "marker"
          ? [{ text: body.text, sourceId: item.id }]
          : body.kind === "assistant"
            ? body.blocks.flatMap((block) =>
                block.type === "tool_call" &&
                Object.hasOwn(COMPLETION_TOOLS, toolName(block.name)) &&
                block.result
                  ? [{ text: block.result.text, sourceId: `tool:${block.call_id}` }]
                  : [],
              )
            : [];
    for (const { text, sourceId } of texts) {
      for (const envelope of text.matchAll(
        /<task-result\b([^>]*)>\s*([\s\S]*?)\s*<\/task-result>/g,
      )) {
        const id = /\bid="([A-Za-z0-9_.-]+)"/.exec(envelope[1]!)?.[1];
        const status = /\bstatus="(completed|failed|aborted)"/.exec(envelope[1]!)?.[1] as
          ChildCompletion["status"] | undefined;
        if (!id || !status) continue;
        const report = /<output>\n?([\s\S]*?)\n?<\/output>/.exec(envelope[2]!)?.[1] ?? null;
        completions.push({ id, status, report, createdMs: item.created_ms, sourceId });
      }
    }
  }
  cached.set(items, completions);
  return completions;
}

const WAKE: Record<ChildCompletion["status"], WakeStatus> = {
  completed: "done",
  failed: "failed",
  aborted: "stopped",
};

/** Wake rows for the agents on the roster that the transcript reports finished. */
export function subagentNotifications(
  agents: readonly SubagentInfo[],
  completions: readonly ChildCompletion[],
): SubagentNotification[] {
  return agents.flatMap((agent) =>
    completions
      .filter((completion) => completion.id === agent.id)
      .map((completion) => ({
        agent,
        createdMs: completion.createdMs,
        sourceId: completion.sourceId,
        status: WAKE[completion.status],
        ...(completion.report ? { report: completion.report } : {}),
      })),
  );
}
