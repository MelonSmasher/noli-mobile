import type { ForgeResourceHandle } from "@melonsmasher/noli-contracts";
import { useIsFocused } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useServers, type UiErrorLike } from "../../data";
import { failureOf } from "./client";
import { useTasksClient } from "./hooks";
import {
  applyOlderPages,
  mergeAttemptPage,
  type AttemptCursor,
  type MachineAttempt,
} from "./model/attempts";
import { tasksAvailable } from "./model/project";

export interface IssueAttempts {
  readonly rows: readonly MachineAttempt[];
  /** Per machine that couldn't answer. */
  readonly errors: ReadonlyMap<string, UiErrorLike>;
  readonly loading: boolean;
  /** Some machine has older attempts than those shown. */
  readonly hasOlder: boolean;
  /** Reads the next page from every machine that has one and merges it in. */
  older(): void;
  refresh(): void;
}

/**
 * An issue's attempts on every connected machine that offers Tasks
 * (desktop `TaskAttempts`): each machine reads them with its own acting
 * account for the repository. An attempt is operated only on the machine
 * that owns it.
 */
export function useIssueAttempts(issue: ForgeResourceHandle | null): IssueAttempts {
  const client = useTasksClient();
  const focused = useIsFocused();
  const servers = useServers();
  const [rows, setRows] = useState<readonly MachineAttempt[]>([]);
  const [errors, setErrors] = useState<ReadonlyMap<string, UiErrorLike>>(new Map());
  const [loading, setLoading] = useState(false);
  /** Each machine's next-page cursor and the account its reads use. */
  const [cursors, setCursors] = useState<ReadonlyMap<string, AttemptCursor>>(new Map());
  const [revision, setRevision] = useState(0);
  const machines = useMemo(
    () =>
      servers
        .filter((server) => server.online && server.serverId && tasksAvailable(server.features))
        .map((server) => ({ machineId: server.machineId, serverId: server.serverId! })),
    [servers],
  );
  const machinesKey = JSON.stringify(machines);
  const issueKey = issue ? JSON.stringify(issue) : null;

  useEffect(() => {
    if (!issue || !focused) return;
    let current = true;
    const repository = { origin: issue.origin, id: issue.repository };
    void Promise.resolve()
      .then(() => {
        if (current) setLoading(true);
      })
      .then(() =>
        Promise.all(
          machines.map(async ({ machineId, serverId }) => {
            try {
              const context = await client.read(machineId, {
                command: "forge",
                request: { op: "cache_context", repository },
              });
              if (context.op !== "cache_context") throw new Error("No forge account answer.");
              const page = await client.read(machineId, {
                command: "tasks.attempt_history",
                request: { issue: { ...issue, account: context.result.account }, before: null },
              });
              return { machineId, serverId, account: context.result.account, page, error: null };
            } catch (cause) {
              return { machineId, serverId, account: "", page: null, error: failureOf(cause) };
            }
          }),
        ),
      )
      .then((answers) => {
        if (!current) return;
        let merged: MachineAttempt[] = [];
        const failed = new Map<string, UiErrorLike>();
        const next = new Map<string, AttemptCursor>();
        for (const answer of answers) {
          if (answer.page) {
            merged = mergeAttemptPage(merged, answer.machineId, answer.serverId, answer.page, true);
            if (answer.page.next) {
              next.set(answer.machineId, {
                serverId: answer.serverId,
                account: answer.account,
                before: answer.page.next,
              });
            }
          } else if (answer.error) failed.set(answer.machineId, answer.error);
        }
        setRows(merged);
        setErrors(failed);
        setCursors(next);
        setLoading(false);
      });
    return () => {
      current = false;
    };
    // `machinesKey` and `issueKey` stand for `machines` and `issue`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, machinesKey, issueKey, focused, revision]);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const older = useCallback(() => {
    if (!issue || loading || !cursors.size) return;
    setLoading(true);
    void Promise.all(
      [...cursors].map(async ([machineId, cursor]) => {
        try {
          const page = await client.read(machineId, {
            command: "tasks.attempt_history",
            request: { issue: { ...issue, account: cursor.account }, before: cursor.before },
          });
          return { machineId, cursor, page, error: null };
        } catch (cause) {
          return { machineId, cursor, page: null, error: failureOf(cause) };
        }
      }),
    ).then((answers) => {
      const next = applyOlderPages({ rows, cursors, errors }, answers);
      setRows(next.rows);
      setErrors(next.errors);
      setCursors(next.cursors);
      setLoading(false);
    });
  }, [client, issue, loading, cursors, rows, errors]);
  return { rows, errors, loading, hasOlder: cursors.size > 0, older, refresh };
}
