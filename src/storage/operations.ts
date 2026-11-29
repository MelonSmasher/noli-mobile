import type {
  CommandId,
  CommandStatus,
  ErrorClass,
  UiCommand,
  UiError,
} from "@melonsmasher/noli-contracts";

import { isLive, StaleNamespaceError, type NamespaceHandle, type StorageContext } from "./context";
import {
  holdAgain,
  keyColumns,
  keyFromColumns,
  settleSend,
  type DraftKey,
  type DraftRecovery,
  type RecoveryKind,
} from "./drafts";
import { toPosition, type StreamPosition } from "./position";
import type { SqlExecutor } from "./sql";

/*
 * Operation intents. Before a mutation is dispatched its command id, server,
 * kind and target identifiers are on disk; nothing else of the command is
 * (no prompt text, no answers, no terminal bytes: terminal commands are
 * never journaled). After an unknown outcome or a restart the receipt is
 * asked for with `commands.status`, never by resending; an outcome that
 * can't be established stays visibly uncertain until the user retries or
 * dismisses it.
 *
 * - `pending`: dispatched (or about to be) by this process.
 * - `unresolved`: outcome unknown (connection lost, process ended); query
 *   `commands.status` for it.
 * - `succeeded` / `failed`: known, from the result or the receipt.
 * - `not_received`: the server holds no receipt for it, so it never ran.
 * - `uncertain`: no receipt can be had (the server was reset or the phone
 *   re-enrolled); it may or may not have run.
 *
 * `not_received` and `uncertain` need an explicit, informed retry; nothing
 * here or in the runtime resends on its own.
 */

export type OperationState =
  "pending" | "unresolved" | "succeeded" | "failed" | "not_received" | "uncertain";

export type OperationReason =
  "process_ended" | "connection_lost" | "server_reset" | "identity_changed";

/** The identifier fields of a command (`id` and `*_id`), never its content. */
export type OperationTarget = Readonly<Record<string, string>>;

export interface OperationRecord {
  readonly commandId: CommandId;
  readonly namespace: number;
  readonly kind: string;
  readonly target: OperationTarget;
  readonly state: OperationState;
  readonly reason: OperationReason | null;
  /** `class/code` of a failure. */
  readonly errorCode: string | null;
  /** The receipt outlived its stored result: the outcome is known, the result is not. */
  readonly resultPruned: boolean;
  readonly attempts: number;
  readonly createdMs: number;
  readonly updatedMs: number;
  /** The facade's admitted `Operation` JSON; `null` for intents journaled without one. */
  readonly operation: string | null;
  /** The target revision the call carried. */
  readonly expected: StreamPosition | null;
  /** The draft it was made for (a send, a new thread's create); kept until dismissed. */
  readonly owner: DraftKey | null;
}

export class JournalError extends Error {
  override readonly name = "JournalError";
}

/** Errors after which the server may or may not have run the command. */
const UNKNOWN_OUTCOME: ReadonlySet<ErrorClass> = new Set(["transport", "unavailable", "cancelled"]);

/** States an outcome settled: a later result or receipt never moves them. */
const SETTLED: ReadonlySet<OperationState> = new Set([
  "succeeded",
  "failed",
  "not_received",
  "uncertain",
]);

const MAX_ID_LENGTH = 256;

interface Row {
  command_id: string;
  ns: number;
  kind: string;
  target: string;
  state: OperationState;
  reason: OperationReason | null;
  error_code: string | null;
  result_pruned: number;
  attempts: number;
  created_ms: number;
  updated_ms: number;
  operation: string | null;
  expected: string | null;
  owner: string | null;
}

const COLUMNS =
  "command_id, ns, kind, target, state, reason, error_code, result_pruned, attempts, created_ms," +
  " updated_ms, operation, expected, owner";

function record(row: Row): OperationRecord {
  return {
    commandId: row.command_id,
    namespace: row.ns,
    kind: row.kind,
    target: JSON.parse(row.target) as OperationTarget,
    state: row.state,
    reason: row.reason,
    errorCode: row.error_code,
    resultPruned: row.result_pruned === 1,
    attempts: row.attempts,
    createdMs: row.created_ms,
    updatedMs: row.updated_ms,
    operation: row.operation,
    expected: row.expected === null ? null : toPosition(row.expected),
    owner: row.owner === null ? null : keyFromColumns(JSON.parse(row.owner) as string[]),
  };
}

/**
 * What the facade admitted: its `Operation` text (identifiers
 * only) and the target revision the call carried, kept so a relaunch asks
 * the same server about the same command and a retry sends the same call;
 * and the draft it was made for, if any (its key: identifiers only).
 */
export interface AdmittedIntent {
  readonly operation: string;
  readonly expected: StreamPosition | null;
  readonly owner?: DraftKey | null;
}

/** The kind and target identifiers of `command`; rejects terminal commands. */
export function describeCommand(command: UiCommand): { kind: string; target: OperationTarget } {
  const kind = command.command;
  if (kind.startsWith("terminal.")) {
    throw new JournalError("Terminal input is ephemeral and is never journaled.");
  }
  const target: Record<string, string> = {};
  for (const [field, value] of Object.entries(command)) {
    if (field !== "id" && !field.endsWith("_id")) continue;
    if (typeof value !== "string") continue;
    if (value.length > MAX_ID_LENGTH) {
      throw new JournalError(`${kind}.${field} is longer than an identifier can be.`);
    }
    target[field] = value;
  }
  return { kind, target };
}

/** Records an intent inside a caller's transaction. */
export async function insertIntent(
  tx: SqlExecutor,
  ns: NamespaceHandle,
  commandId: CommandId,
  command: UiCommand,
  now: number,
  admitted: AdmittedIntent | null = null,
): Promise<void> {
  const { kind, target } = describeCommand(command);
  if (!(await isLive(tx, ns))) throw new StaleNamespaceError(ns);
  const existing = await tx.get("SELECT 1 AS present FROM operations WHERE command_id = ?", [
    commandId,
  ]);
  if (existing) throw new JournalError(`Command ${commandId} is already journaled.`);
  await tx.run(
    `INSERT INTO operations
       (command_id, ns, kind, target, state, created_ms, updated_ms, operation, expected, owner)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
    [
      commandId,
      ns.id,
      kind,
      JSON.stringify(target),
      now,
      now,
      admitted?.operation ?? null,
      admitted?.expected ?? null,
      admitted?.owner ? JSON.stringify(keyColumns(admitted.owner)) : null,
    ],
  );
}

/** Marks open intents of a namespace uncertain: their server state is gone for this phone. */
export async function abandonIntents(
  tx: SqlExecutor,
  nsId: number,
  reason: "server_reset" | "identity_changed",
  now: number,
): Promise<void> {
  const open = await tx.all<{ command_id: string }>(
    "SELECT command_id FROM operations WHERE ns = ? AND state IN ('pending', 'unresolved')",
    [nsId],
  );
  for (const { command_id: commandId } of open) {
    await setState(tx, commandId, "uncertain", { reason }, now);
  }
}

async function setState(
  tx: SqlExecutor,
  commandId: string,
  state: OperationState,
  detail: {
    reason?: OperationReason;
    errorCode?: string;
    resultPruned?: boolean;
    message?: string;
  },
  now: number,
): Promise<void> {
  await tx.run(
    `UPDATE operations SET state = ?, reason = ?, error_code = ?, result_pruned = ?, updated_ms = ?
     WHERE command_id = ?`,
    [
      state,
      detail.reason ?? null,
      detail.errorCode ?? null,
      detail.resultPruned ? 1 : 0,
      now,
      commandId,
    ],
  );
  // A send held its draft until now: success drops the copy, anything else
  // keeps it as a recovered send with the reason.
  const recoveryKind: RecoveryKind | null =
    state === "failed"
      ? "rejected"
      : state === "not_received"
        ? "not_received"
        : state === "uncertain"
          ? "uncertain"
          : null;
  if (state === "succeeded") await settleSend(tx, commandId, null);
  else if (recoveryKind) {
    const recovery: DraftRecovery = {
      kind: recoveryKind,
      message: detail.message ?? null,
      code: detail.errorCode ?? null,
      atMs: now,
    };
    await settleSend(tx, commandId, recovery);
  }
}

export class OperationJournal {
  constructor(private readonly ctx: StorageContext) {}

  /**
   * Durably records the intent to dispatch `command` as `commandId`. Call it
   * before dispatch and dispatch only after it resolves.
   */
  record(
    ns: NamespaceHandle,
    commandId: CommandId,
    command: UiCommand,
    admitted: AdmittedIntent | null = null,
  ): Promise<OperationRecord> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.transaction(async (tx) => {
        await insertIntent(tx, ns, commandId, command, this.ctx.now(), admitted);
        return tx.get<Row>(`SELECT ${COLUMNS} FROM operations WHERE command_id = ?`, [commandId]);
      });
      return record(row!);
    });
  }

  /**
   * No receipt can answer for the command any more: its server is gone
   * (`server_reset`), or it was journaled without the admitted operation a
   * receipt is asked with (`process_ended`). Its outcome is unknowable.
   */
  markUncertain(
    commandId: CommandId,
    reason: "server_reset" | "process_ended",
  ): Promise<OperationRecord> {
    return this.transition(
      commandId,
      ["pending", "unresolved"],
      (tx, now) => setState(tx, commandId, "uncertain", { reason }, now),
      true,
    );
  }

  get(commandId: CommandId): Promise<OperationRecord | null> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.get<Row>(
        `SELECT ${COLUMNS} FROM operations WHERE command_id = ?`,
        [commandId],
      );
      return row && record(row);
    });
  }

  /**
   * The command returned: its result, or the error it failed with. A record
   * a receipt settled meanwhile stays as it is.
   */
  settle(
    commandId: CommandId,
    outcome:
      | { readonly ok: true }
      | { readonly ok: false; readonly error: Pick<UiError, "class" | "code" | "message"> },
  ): Promise<OperationRecord> {
    return this.transition(
      commandId,
      ["pending", "unresolved"],
      (tx, now) => {
        if (outcome.ok) return setState(tx, commandId, "succeeded", {}, now);
        const { error } = outcome;
        if (UNKNOWN_OUTCOME.has(error.class)) {
          return setState(tx, commandId, "unresolved", { reason: "connection_lost" }, now);
        }
        return setState(
          tx,
          commandId,
          "failed",
          { errorCode: `${error.class}/${error.code}`, message: error.message },
          now,
        );
      },
      true,
    );
  }

  /**
   * Applies the server's receipt (`commands.status`) to a pending or
   * unresolved intent; one already settled stays as it is.
   */
  applyStatus(commandId: CommandId, status: CommandStatus): Promise<OperationRecord> {
    return this.transition(
      commandId,
      ["pending", "unresolved"],
      async (tx, now) => {
        switch (status.state) {
          case "running":
            return setState(tx, commandId, "pending", {}, now);
          case "succeeded":
            return setState(tx, commandId, "succeeded", {}, now);
          case "failed":
            return setState(
              tx,
              commandId,
              "failed",
              {
                errorCode: `${status.error.class}/${status.error.code}`,
                message: status.error.message,
              },
              now,
            );
          case "finished":
            return setState(
              tx,
              commandId,
              status.succeeded ? "succeeded" : "failed",
              { resultPruned: true },
              now,
            );
          case "not_received":
            return setState(tx, commandId, "not_received", {}, now);
        }
      },
      true,
    );
  }

  /** Intents whose receipts should be asked for now. */
  unresolved(ns: NamespaceHandle): Promise<OperationRecord[]> {
    return this.list("ns = ? AND state = 'unresolved'", [ns.id]);
  }

  /** Intents the user has to see and decide on: never received or uncertain. */
  needingAttention(): Promise<OperationRecord[]> {
    return this.list("state IN ('not_received', 'uncertain')", []);
  }

  /**
   * The user chose to retry an intent that was not received or is uncertain:
   * it is dispatched again with the same command id, so a server that did run
   * it answers with the existing receipt instead of running it twice.
   */
  retry(commandId: CommandId, consent: { readonly informed: true }): Promise<OperationRecord> {
    if (consent.informed !== true) return Promise.reject(new JournalError("Retry needs consent."));
    return this.transition(commandId, ["not_received", "uncertain"], async (tx, now) => {
      const owner = await tx.get<{ ns: number; generation: number; retired_ms: number | null }>(
        `SELECT n.id AS ns, n.generation, n.retired_ms FROM operations o
         JOIN namespaces n ON n.id = o.ns WHERE o.command_id = ?`,
        [commandId],
      );
      if (!owner || owner.retired_ms !== null) {
        throw new JournalError("The server this command was for is gone; send it again instead.");
      }
      await tx.run(
        `UPDATE operations SET state = 'pending', reason = NULL, error_code = NULL,
           attempts = attempts + 1, updated_ms = ? WHERE command_id = ?`,
        [now, commandId],
      );
      // A send's recovered content goes out again under this id: held until
      // the new outcome settles it, beside anything typed since.
      await holdAgain(tx, commandId);
    });
  }

  /** The user acknowledged an outcome; the record goes. */
  dismiss(commandId: CommandId): Promise<void> {
    return this.ctx.serial(async () => {
      await this.ctx.driver.run(
        "DELETE FROM operations WHERE command_id = ? AND state NOT IN ('pending', 'unresolved')",
        [commandId],
      );
    });
  }

  /** Every operation made for the draft `owner`, in any state, newest first. */
  owned(ns: NamespaceHandle, owner: DraftKey): Promise<OperationRecord[]> {
    return this.ctx.serial(async () => {
      const rows = await this.ctx.driver.all<Row>(
        `SELECT ${COLUMNS} FROM operations WHERE ns = ? AND owner = ?
         ORDER BY created_ms DESC, command_id DESC`,
        [ns.id, JSON.stringify(keyColumns(owner))],
      );
      return rows.map(record);
    });
  }

  /**
   * At startup: intents a previous process left pending have an unknown
   * outcome. Their receipts are asked for, nothing is resent.
   */
  recoverAfterRestart(): Promise<number> {
    return this.ctx.serial(async () => {
      const result = await this.ctx.driver.run(
        `UPDATE operations SET state = 'unresolved', reason = 'process_ended', updated_ms = ?
         WHERE state = 'pending'`,
        [this.ctx.now()],
      );
      return result.changes;
    });
  }

  /** Drops resolved records older than the retention or beyond the count limit. */
  prune(): Promise<void> {
    return this.ctx.serial(async () => {
      const limits = this.ctx.limits;
      await this.ctx.driver.run(
        `DELETE FROM operations WHERE state IN ('succeeded', 'failed') AND owner IS NULL AND (
           updated_ms < ? OR command_id NOT IN (
             SELECT command_id FROM operations WHERE state IN ('succeeded', 'failed')
             AND owner IS NULL ORDER BY updated_ms DESC LIMIT ?))`,
        [this.ctx.now() - limits.resolvedOperationMs, limits.resolvedOperations],
      );
    });
  }

  /**
   * Moves a record from one of the states `from` with `apply`, inside one
   * transaction. `settles`: `apply` records an outcome (a dispatch result
   * or a receipt); a record already settled by another one (succeeded,
   * failed, not received, uncertain) is returned as stored, never moved back
   * or over, so racing settlements of one command are harmless.
   */
  private transition(
    commandId: CommandId,
    from: readonly OperationState[],
    apply: (tx: SqlExecutor, now: number) => Promise<void>,
    settles = false,
  ): Promise<OperationRecord> {
    return this.ctx.serial(async () => {
      const row = await this.ctx.driver.transaction(async (tx) => {
        const current = await tx.get<{ state: OperationState }>(
          "SELECT state FROM operations WHERE command_id = ?",
          [commandId],
        );
        if (!current) throw new JournalError(`Command ${commandId} is not journaled.`);
        if (from.includes(current.state)) {
          await apply(tx, this.ctx.now());
        } else if (!(settles && SETTLED.has(current.state))) {
          throw new JournalError(
            `Command ${commandId} is ${current.state}; expected ${from.join(" or ")}.`,
          );
        }
        return tx.get<Row>(`SELECT ${COLUMNS} FROM operations WHERE command_id = ?`, [commandId]);
      });
      return record(row!);
    });
  }

  private list(where: string, params: (string | number)[]): Promise<OperationRecord[]> {
    return this.ctx.serial(async () => {
      const rows = await this.ctx.driver.all<Row>(
        `SELECT ${COLUMNS} FROM operations WHERE ${where} ORDER BY created_ms, command_id`,
        params,
      );
      return rows.map(record);
    });
  }
}
