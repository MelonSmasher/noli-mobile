import type { AgentOutput, SubagentInfo, TimelineItem } from "@melonsmasher/noli-contracts";
import {
  incomingMessage,
  type ConversationContext,
  type ConversationItem,
  type DirectUserSubmission,
} from "@melonsmasher/noli-presentation/timeline";

/*
 * A child's conversation from the bridge's bounded transcript pages
 * (`agents.output`), turned into timeline items for the root's renderer.
 * Adapted from desktop `child-conversation.ts` and `child-messages.ts`:
 * typed role spans become items, the task becomes
 * the Brief, the explicit yield (or final prose) becomes the Report, and the
 * phone's own successful sends are attributed to "You". Parent and peer
 * exchanges stay communication rows, apart from thinking and tools.
 */

/** Lines per page: the server's default, well under its 500-line and 64 KiB bounds. */
export const PAGE_LINES = 200;

/** A message this phone delivered to the child, kept to attribute it once the bridge records it. */
export interface ChildSubmission extends DirectUserSubmission {
  readonly id: string;
  readonly createdMs: number;
  readonly delivery: "steer" | "follow_up" | "turn";
}

/**
 * Pages newest first from `fetchPage`, `count` of them or back to the
 * beginning, returned oldest first. Null when `current()` turned false.
 * Throws when the bridge sends no typed spans or the offsets stop moving.
 */
export async function readPages(
  agentId: string,
  count: number,
  fetchPage: (offset: number | null) => Promise<AgentOutput>,
  current: () => boolean,
): Promise<AgentOutput[] | null> {
  const pages: AgentOutput[] = [];
  const seen = new Set<number>();
  let offset: number | null = null;
  while (pages.length < count) {
    if (!current()) return null;
    const page = await fetchPage(offset);
    if (!current()) return null;
    if (page.agent_id !== agentId || !Array.isArray(page.spans))
      throw new Error("This machine's OMP bridge doesn't report structured child output.");
    pages.unshift(page);
    if (page.next_offset == null) break;
    if (seen.has(page.next_offset)) throw new Error("The child's history pages stopped advancing.");
    seen.add(page.next_offset);
    offset = page.next_offset;
  }
  return pages;
}

/** Whether older pages exist before the oldest one read. */
export function hasEarlierPages(pages: readonly AgentOutput[]): boolean {
  return pages[0]?.next_offset != null;
}

function toolArguments(text: string, tool: string | null): Record<string, unknown> {
  // Released bridges send name(JSON); a clipped page keeps partial text.
  const prefix = `${tool}(`;
  const json =
    tool && text.startsWith(prefix) && text.endsWith(")") ? text.slice(prefix.length, -1) : text;
  try {
    const value: unknown = JSON.parse(json);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // A bounded page may hold only part of the arguments.
  }
  return { "Partial arguments": text };
}

interface Fragment {
  readonly id: string;
  readonly role: string;
  readonly tool: string | null;
  readonly created_ms: number;
  text: string;
}

/** Typed role spans as items, joining a fragment that straddles a page edge (desktop `childTimeline`). */
export function childTimeline(
  pages: readonly AgentOutput[],
  bindingId: string,
  context: ConversationContext,
): ConversationItem[] {
  const fragments: Fragment[] = [];
  for (const page of pages) {
    for (const [index, span] of page.spans.entries()) {
      // System and developer records are not conversation output.
      if (span.role === "system" || span.role === "developer") continue;
      const text = page.text.slice(span.start, span.end);
      const last = fragments.at(-1);
      if (
        index === 0 &&
        last?.id === span.id &&
        last.role === span.role &&
        last.tool === (span.tool ?? null)
      )
        last.text += `\n${text}`;
      else
        fragments.push({
          id: span.id,
          role: span.role,
          tool: span.tool ?? null,
          created_ms: span.created_ms,
          text,
        });
    }
  }
  // Match the phone's sends to the user spans the bridge recorded after them, newest first, once each.
  const submissions = [...(context.userMessages ?? [])];
  const human = new Map<Fragment, number>();
  for (let index = fragments.length - 1; index >= 0 && submissions.length; index--) {
    const part = fragments[index]!;
    if (part.role !== "user" || part.created_ms <= 0) continue;
    const match = submissions.findLastIndex(
      (sent) =>
        sent.text === part.text &&
        part.created_ms > sent.afterCreatedMs &&
        !sent.existingUserIds.includes(part.id),
    );
    if (match === -1) continue;
    human.set(part, context.userMessages!.indexOf(submissions[match]!));
    submissions.splice(match, 1);
  }
  const occurrences = new Map<string, number>();
  const callOccurrences = new Map<string, number>();
  const pending = new Map<string, { nativeId: string; tool: string; callId: string }>();
  return fragments.map((part): ConversationItem => {
    // One native message id can cover text and several calls; row identity tells them apart.
    const identity = `${part.id}:${part.role}:${part.tool ?? "text"}`;
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    const id = `${identity}:${occurrence}`;
    let body: TimelineItem["body"];
    if (part.role === "user") {
      pending.clear();
      body = { kind: "user_message", text: part.text };
    } else if (part.role === "toolCall" || (part.role === "assistant" && part.tool !== null)) {
      const tool = part.tool ?? "Tool";
      const callOccurrence = callOccurrences.get(part.id) ?? 0;
      callOccurrences.set(part.id, callOccurrence + 1);
      const callId = callOccurrence === 0 ? part.id : id;
      pending.set(callId, { nativeId: part.id, tool, callId });
      const args = toolArguments(part.text, part.tool);
      body = {
        kind: "assistant",
        blocks: [
          {
            type: "tool_call",
            name: tool,
            call_id: callId,
            arguments: args,
            ...(typeof args.i === "string" ? { intent: args.i } : {}),
            result: null,
          },
        ],
        model: null,
        error: null,
        aborted: false,
      };
    } else if (part.role === "assistant" || part.role === "thinking") {
      body = {
        kind: "assistant",
        blocks: [
          part.role === "thinking"
            ? { type: "thinking", text: part.text }
            : { type: "text", text: part.text },
        ],
        model: null,
        error: null,
        aborted: false,
      };
    } else if (part.role === "toolResult") {
      const tool = part.tool ?? "Tool";
      // The public bridge omits the call id on results: pair an exact id, or the one open call of that name.
      const candidates = [...pending.values()].filter((call) => call.tool === tool);
      const exact = candidates.filter((call) => call.nativeId === part.id);
      const match =
        exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : undefined;
      if (match) pending.delete(match.callId);
      body = {
        kind: "tool_result",
        tool,
        call_id: match?.callId ?? id,
        text: part.text,
        is_error: false,
      };
    } else body = { kind: "marker", text: part.text };
    const submission = human.get(part);
    return {
      id,
      created_ms: part.created_ms,
      binding_id: bindingId,
      entry_id: null,
      turn_id: null,
      on_path: true,
      body,
      conversationContext: context,
      ...(body.kind === "user_message"
        ? {
            annotation: {
              kind: "origin" as const,
              ...(submission !== undefined ? { userSubmission: submission } : {}),
              label:
                submission !== undefined
                  ? `You → ${context.agentName ?? context.agentId ?? "agent"}`
                  : "Task or user message · origin unavailable",
            },
          }
        : {}),
    };
  });
}

function textItem(
  id: string,
  text: string,
  createdMs: number,
  agentId: string,
  context: ConversationContext,
): ConversationItem {
  return {
    id,
    binding_id: agentId,
    created_ms: createdMs,
    entry_id: null,
    turn_id: null,
    on_path: true,
    conversationContext: context,
    body: {
      kind: "assistant",
      blocks: [{ type: "text", text }],
      model: null,
      error: null,
      aborted: false,
    },
  };
}

/** A successful explicit yield outranks final prose (desktop `childReport`). */
export function childReport(
  items: readonly ConversationItem[],
  agent: SubagentInfo,
): { readonly text: string; readonly itemId: string } | null {
  let result: { text: string; itemId: string } | null = null;
  const failures = new Set(
    items.flatMap((item) =>
      item.body.kind === "tool_result" && item.body.is_error ? [item.body.call_id] : [],
    ),
  );
  for (const item of items) {
    if (item.body.kind !== "assistant") continue;
    for (const block of item.body.blocks) {
      if (
        block.type !== "tool_call" ||
        block.name.split(/[.:/]/).at(-1) !== "yield" ||
        failures.has(block.call_id) ||
        block.result?.is_error
      )
        continue;
      const args = block.arguments;
      if (
        !args ||
        typeof args !== "object" ||
        Array.isArray(args) ||
        !("data" in args) ||
        ("type" in args && Array.isArray(args.type))
      )
        continue;
      result = {
        text:
          typeof args.data === "string" ? args.data : (JSON.stringify(args.data, null, 2) ?? ""),
        itemId: item.id,
      };
    }
  }
  if (result || agent.status !== "completed") return result;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.body.kind !== "assistant") continue;
    const text = item.body.blocks
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n\n")
      .trim();
    if (text) return { text, itemId: item.id };
  }
  return null;
}

const DELIVERY_LABEL: Readonly<Record<ChildSubmission["delivery"], string>> = {
  steer: "Steer",
  follow_up: "Follow-up",
  turn: "Turn",
};

/** Who the child is talking to: its own id and name, its parent, and every known agent. */
export function childContext(
  agent: SubagentInfo,
  all: readonly SubagentInfo[],
  submissions: readonly ChildSubmission[],
): ConversationContext {
  return {
    agentId: agent.id,
    agentName: agent.agent,
    parentId: agent.parent_id ?? null,
    parentName: all.find((parent) => parent.id === agent.parent_id)?.agent ?? null,
    agents: all.map((row) => ({ id: row.id, name: row.agent })),
    userMessages: submissions,
  };
}

/**
 * The child's items for the timeline (desktop `childMessages` → `timeline`):
 * Brief first, the transcript with exchanges relabelled and the report
 * lifted out of the prose, the phone's sends not yet recorded as queued, and
 * the Report last. Status transitions are not invented: the roster row shows
 * the current state.
 */
export function childItems(
  pages: readonly AgentOutput[],
  agent: SubagentInfo,
  context: ConversationContext,
  submissions: readonly ChildSubmission[],
  returnedReport: string | null,
): ConversationItem[] {
  const items = childTimeline(pages, agent.id, context);
  const report = returnedReport
    ? { text: returnedReport, itemId: "returned-report" }
    : childReport(items, agent);
  const out: ConversationItem[] = [];
  const brief = agent.task?.trim();
  if (brief) {
    const item = textItem(`brief:${agent.id}`, brief, agent.created_at ?? 0, agent.id, context);
    item.presentation = "brief";
    out.push(item);
  }
  const matched = new Set<string>();
  for (const item of items) {
    const body = item.body;
    if (body.kind === "user_message" || body.kind === "marker") {
      // Parent and peer exchanges stay as recorded: the timeline's
      // communication grouping recognises them from the context.
      if (incomingMessage(body.text, context)?.annotation.exchange) out.push(item);
      else if (item.annotation?.userSubmission !== undefined) {
        const sent = submissions[item.annotation.userSubmission];
        if (sent) matched.add(sent.id);
        out.push({ ...item, annotation: { ...item.annotation, receipt: "delivered" } });
      } else if (!(brief && body.kind === "user_message" && body.text.trim() === brief)) {
        out.push(item);
      }
    } else if (body.kind === "assistant") {
      // The report's prose moves to the Report; its item stays for any thinking or calls.
      if (item.id !== report?.itemId || body.blocks.some((block) => block.type !== "text"))
        out.push(item);
    } else out.push(item);
  }
  // Admission is shown at once, without claiming the child has read it.
  for (const sent of submissions) {
    if (matched.has(sent.id)) continue;
    out.push({
      ...textItem(sent.id, sent.text, sent.createdMs, agent.id, context),
      body: { kind: "user_message", text: sent.text },
      annotation: {
        kind: "origin",
        label: `You → ${agent.agent || agent.id} · ${DELIVERY_LABEL[sent.delivery]}`,
        receipt: "queued",
      },
    });
  }
  if (report) {
    const item = textItem(
      `report:${agent.id}:${report.itemId}`,
      report.text,
      items.at(-1)?.created_ms ?? 0,
      agent.id,
      context,
    );
    item.presentation = "report";
    out.push(item);
  }
  return out;
}

/**
 * The submission record for a delivery the bridge acknowledged: its text and
 * the transcript boundary at the moment it was sent, so it matches only a
 * user span recorded after it.
 */
export function submissionFor(
  id: string,
  text: string,
  delivery: ChildSubmission["delivery"],
  pages: readonly AgentOutput[],
  nowMs: number,
): ChildSubmission {
  const spans = pages.flatMap((page) => page.spans);
  return {
    id,
    createdMs: nowMs,
    text,
    delivery,
    afterCreatedMs: spans.reduce((latest, span) => Math.max(latest, span.created_ms), 0),
    existingUserIds: spans.filter((span) => span.role === "user").map((span) => span.id),
  };
}
