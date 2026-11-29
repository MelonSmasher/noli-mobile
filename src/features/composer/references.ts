import type {
  CommandOption,
  HistoryPage,
  ThreadSummary,
  UiCommand,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";
import {
  contextReferenceSource,
  parseContextReferences,
  referenceSearchScore,
  slashCommands,
  type ComposerTrigger,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";

import type { ReferenceServer } from "./port";

/*
 * The composer's `/`, `@` and `#` menus and live thread references, ported
 * from desktop `Composer.svelte`, `thread-picker.ts` and
 * `thread-references.ts`. Editor slash commands are desktop-only and are
 * not offered.
 */

export const MENU_LIMIT = 12;

/**
 * Desktop slash ranking: Noli's commands, then OMP's and skills, best score
 * first. A `skill` trigger (an inline `/` or T3's `$`) and a `/skill:`
 * query list skills only.
 */
export function slashMatches(
  native: readonly CommandOption[] | null | undefined,
  trigger: ComposerTrigger,
): CommandOption[] {
  const skillOnly = trigger.kind === "skill" || trigger.query.startsWith("skill:");
  const query = trigger.query.replace(/^skill:/i, "");
  return slashCommands(native ? [...native] : null)
    .map((command) => ({
      command,
      score: referenceSearchScore(
        query,
        command.name.replace(/^skill:/, ""),
        command.description ?? "",
      ),
    }))
    .filter(({ command, score }) => score > 0 && (!skillOnly || command.source === "skill"))
    .sort((a, b) => b.score - a.score || a.command.name.localeCompare(b.command.name))
    .slice(0, MENU_LIMIT)
    .map(({ command }) => command);
}

export interface ThreadCandidate {
  readonly key: string;
  readonly machineId: string;
  readonly serverId: string;
  readonly device: string;
  readonly thread: ThreadSummary;
  readonly snoozed: boolean;
  readonly status: string;
}

function threadStatus(activity: ThreadSummary["activity"]): string {
  if (activity === "needs_input") return "Waiting for input";
  if (activity === "idle") return "Idle";
  return activity.charAt(0).toUpperCase() + activity.slice(1);
}

/** Desktop `threadCandidates`: only synced, connected, verified inbox rows can be a live source. */
export function threadCandidates(
  servers: readonly ReferenceServer[],
  current: { machineId: string; threadId: string; serverId: string | null } | null,
  query: string,
  now = Date.now(),
): ThreadCandidate[] {
  const matches: { candidate: ThreadCandidate; score: number }[] = [];
  for (const server of servers) {
    if (!server.online || !server.synced || !server.serverId) continue;
    for (const thread of server.threads) {
      if (thread.state !== "active" || thread.settlement.settled || !thread.binding_id) continue;
      const isCurrent =
        thread.id === current?.threadId &&
        (server.machineId === current.machineId || server.serverId === current.serverId);
      if (isCurrent) continue;
      const status = threadStatus(thread.activity);
      const snoozed = (thread.snoozed_until_ms ?? 0) > now;
      const score = referenceSearchScore(
        query,
        thread.title || "Untitled",
        `${server.label} ${status} ${snoozed ? "snoozed" : ""}`,
      );
      if (score > 0) {
        matches.push({
          score,
          candidate: {
            key: `${server.machineId}/${thread.id}`,
            machineId: server.machineId,
            serverId: server.serverId,
            device: server.label,
            thread,
            snoozed,
            status,
          },
        });
      }
    }
  }
  return matches
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.candidate.thread.last_activity_ms - a.candidate.thread.last_activity_ms ||
        a.candidate.key.localeCompare(b.candidate.key),
    )
    .slice(0, MENU_LIMIT)
    .map((match) => match.candidate);
}

export const THREAD_SNAPSHOT_BYTES = 16 * 1024;
export const THREAD_HISTORY_LIMIT = 50;

const encoder = new TextEncoder();

/** Bounds UTF-8 size without splitting a character. */
function boundedText(text: string, bytes: number): string {
  const encoded = encoder.encode(text.slice(0, bytes));
  return new TextDecoder().decode(encoded.subarray(0, bytes), { stream: true });
}

/** Desktop `threadSnapshot`: heading plus the newest readable messages, ≤ 16 KiB. */
export function threadSnapshot(candidate: ThreadCandidate, history: HistoryPage): string {
  const bindingId = candidate.thread.binding_id;
  if (!bindingId) throw new Error("This thread has no recorded conversation.");
  const heading = `Thread: ${candidate.thread.title || "Untitled"}\nDevice: ${candidate.device}\nStatus: ${candidate.status}${candidate.snoozed ? " · Snoozed" : ""}\nBinding: ${bindingId}\n\n`;
  let snapshot = boundedText(heading, 2048);
  let remaining = THREAD_SNAPSHOT_BYTES - encoder.encode(snapshot).length;
  const entries: string[] = [];
  for (const item of [...history.items].reverse()) {
    if (!item.on_path || item.binding_id !== bindingId) continue;
    const body = item.body;
    let text: string;
    if (body.kind === "user_message" || (body.kind === "prompt" && body.state === "sent"))
      text = `User: ${body.text}`;
    else if (body.kind === "assistant")
      text = `Assistant: ${body.blocks
        .flatMap((block) => (block.type === "text" && "text" in block ? [block.text] : []))
        .join("\n")}`;
    else continue;
    if (!text.slice(text.indexOf(":") + 1).trim()) continue;
    const entry = boundedText(text, Math.max(0, remaining - 2));
    if (!entry) break;
    entries.push(entry);
    remaining -= encoder.encode(entry).length + 2;
    if (remaining <= 2) break;
  }
  return snapshot + entries.reverse().join("\n\n");
}

export type Call = (machineId: string, command: UiCommand) => Promise<UiCommandResult>;

/** The `call` result as the variant of the command that was sent (checked, not assumed). */
export function resultOf<C extends UiCommandResult["command"]>(
  result: UiCommandResult,
  command: C,
): Extract<UiCommandResult, { command: C }> {
  if (result.command !== command)
    throw new Error(`Unexpected ${result.command} result for ${command}.`);
  // The equal `command` discriminates the union; TypeScript cannot narrow by a generic.
  const matched = result as Extract<UiCommandResult, { command: C }>;
  return matched;
}

/** Desktop `captureThreadReference`: reads history only; provenance grants nothing. */
export async function captureThreadReference(
  candidate: ThreadCandidate,
  call: Call,
  current: () => boolean,
  capturedAt = Date.now(),
): Promise<string> {
  const ensureCurrent = () => {
    if (!current())
      throw new Error("The conversation or referenced thread changed. Select the thread again.");
  };
  ensureCurrent();
  const bindingId = candidate.thread.binding_id;
  if (!bindingId) throw new Error("This thread has no recorded conversation.");
  const history = resultOf(
    await call(candidate.machineId, {
      command: "threads.binding_history",
      thread_id: candidate.thread.id,
      binding_id: bindingId,
      before: null,
      limit: THREAD_HISTORY_LIMIT,
    }),
    "threads.binding_history",
  ).result;
  ensureCurrent();
  const reference: ContextReference = {
    version: 1,
    kind: "thread",
    label: (candidate.thread.title || "Untitled").slice(0, 512),
    mode: "live",
    text: threadSnapshot(candidate, history),
    capturedAt,
    source: {
      machineId: candidate.machineId,
      serverId: candidate.serverId,
      threadId: candidate.thread.id,
    },
  };
  return contextReferenceSource(reference);
}

export interface PreparedThreadReferences {
  readonly text: string;
  /** Labels of live references that fell back to their captured excerpt. */
  readonly capturedOnly: readonly string[];
}

/** The facade's UiError class of a failed call (`ClientError.error.class`), when it is one. */
export function errorClass(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("error" in error)) return null;
  const inner = error.error;
  if (typeof inner !== "object" || inner === null || !("class" in inner)) return null;
  return typeof inner.class === "string" ? inner.class : null;
}

/**
 * Desktop `prepareThreadReferences`: a live `#thread` chip is a permission
 * issued at send time (delegate on the source, activate on the destination);
 * when live access is unavailable it falls back to its captured excerpt.
 */
export async function prepareThreadReferences(
  text: string,
  machineId: string,
  threadId: string,
  call: Call,
  current: () => boolean,
): Promise<PreparedThreadReferences> {
  const references = parseContextReferences(text).filter(
    (item) => item.reference.kind === "thread" && item.reference.mode === "live",
  );
  if (!references.length) return { text, capturedOnly: [] };
  const ensureCurrent = () => {
    if (!current()) throw new Error("The conversation changed. Your message was not sent.");
  };
  ensureCurrent();
  const captured = (reference: ContextReference): ContextReference => {
    const { referenceId: _old, ...source } = reference.source;
    return { ...reference, mode: "captured", source };
  };
  let destination: Extract<UiCommandResult, { command: "context.reference_prepare" }>["result"];
  try {
    destination = resultOf(
      await call(machineId, { command: "context.reference_prepare", thread_id: threadId }),
      "context.reference_prepare",
    ).result;
  } catch (error) {
    ensureCurrent();
    if (
      errorClass(error) !== "capability" ||
      references.some((item) => !item.reference.text.trim())
    )
      throw error;
    let result = text;
    for (const item of [...references].reverse())
      result =
        result.slice(0, item.start) +
        contextReferenceSource(captured(item.reference)) +
        result.slice(item.end);
    return {
      text: result,
      capturedOnly: [...new Set(references.map((item) => item.reference.label))],
    };
  }
  ensureCurrent();
  const unique = [...new Map(references.map((item) => [item.source, item])).values()];
  for (const { reference } of unique) {
    const source = reference.source;
    if (!source.machineId || !source.threadId || !source.serverId)
      throw new Error(
        "This live thread reference has no verified source identity. Select the thread again.",
      );
  }
  const prepared = await Promise.all(
    unique.map(
      async ({ reference }): Promise<{ reference: ContextReference; captured: boolean }> => {
        const source = reference.source;
        const sourceMachine = source.machineId!;
        const sourceThread = source.threadId!;
        let issued: string | undefined;
        try {
          const grant = resultOf(
            await call(sourceMachine, {
              command: "context.reference_delegate",
              thread_id: sourceThread,
              destination,
            }),
            "context.reference_delegate",
          ).result;
          issued = grant.reference_id;
          ensureCurrent();
          if (
            grant.source.server_id !== source.serverId ||
            grant.source.thread_id !== source.threadId ||
            grant.destination.server_id !== destination.server_id ||
            grant.destination.machine_id !== destination.machine_id ||
            grant.destination.thread_id !== destination.thread_id ||
            grant.destination.binding_id !== destination.binding_id
          )
            throw new Error(
              "The referenced server or owning conversation identity changed. Select the thread again.",
            );
          await call(machineId, {
            command: "context.reference_activate",
            thread_id: threadId,
            source_machine_id: grant.source.machine_id,
            reference_id: grant.reference_id,
          });
          ensureCurrent();
          return {
            reference: { ...reference, source: { ...source, referenceId: grant.reference_id } },
            captured: false,
          };
        } catch (error) {
          if (issued) {
            try {
              await call(sourceMachine, {
                command: "context.reference_revoke",
                thread_id: sourceThread,
                reference_id: issued,
              });
            } catch {
              // The source bounds unactivated grants; cleanup failure never authorizes.
            }
          }
          ensureCurrent();
          const kind = errorClass(error);
          if (
            !kind ||
            !["transport", "unavailable", "capability"].includes(kind) ||
            !reference.text.trim()
          )
            throw error;
          return { reference: captured(reference), captured: true };
        }
      },
    ),
  );
  const replacements = new Map(
    unique.map((item, index) => [item.source, prepared[index]!.reference]),
  );
  let result = text;
  for (const item of [...references].reverse())
    result =
      result.slice(0, item.start) +
      contextReferenceSource(replacements.get(item.source)!) +
      result.slice(item.end);
  return {
    text: result,
    capturedOnly: unique.flatMap((item, index) =>
      prepared[index]!.captured ? [item.reference.label] : [],
    ),
  };
}
