import type { Settings, UiCommand, UiCommandResult } from "@melonsmasher/noli-contracts";
import { useEffect, useState } from "react";

import { useAppData, useServer } from "../../data";
import { resultOf } from "./model/outcome";

export type CallState<T> =
  | { readonly state: "idle" }
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly value: T }
  | { readonly state: "failed"; readonly error: unknown };

/**
 * A read (`data.call`, not journaled) re-run when `key` changes and the
 * machine is connected. A result for an older key is dropped.
 */
export function useRead<T>(
  machineId: string,
  command: UiCommand | null,
  pick: (result: UiCommandResult) => T | null,
): CallState<T> {
  const data = useAppData();
  const online = useServer(machineId)?.online ?? false;
  const key = command ? JSON.stringify(command) : null;
  const active = key !== null && online ? `${machineId}\u0000${key}` : null;
  const [settled, setSettled] = useState<{
    readonly for: string;
    readonly value: CallState<T>;
  } | null>(null);
  useEffect(() => {
    if (!active || !command) return;
    let current = true;
    data.call(machineId, { command }).then(
      (result) => {
        if (!current) return;
        const value = pick(result);
        setSettled({
          for: active,
          value:
            value === null
              ? { state: "failed", error: new Error(`Unexpected answer: ${result.command}`) }
              : { state: "ready", value },
        });
      },
      (error: unknown) => {
        if (current) setSettled({ for: active, value: { state: "failed", error } });
      },
    );
    return () => {
      current = false;
    };
    // `command` is identified by `active`; `pick` is a pure narrowing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, active]);
  if (!active) return { state: "idle" };
  return settled?.for === active ? settled.value : { state: "loading" };
}

const SETTINGS_GET: UiCommand = { command: "settings.get" };

/**
 * The machine's settings for new-thread defaults (default workspace, clone
 * folder, OMP profile). Null while unread or refused: the defaults then fall
 * back to desktop's (worktree on, home folder, server profile).
 */
export function useMachineSettings(machineId: string): Settings | null {
  const read = useRead(
    machineId,
    SETTINGS_GET,
    (result) => resultOf(result, "settings.get")?.result ?? null,
  );
  return read.state === "ready" ? read.value : null;
}
