import type { UiCommand, UiCommandResult } from "@melonsmasher/noli-contracts";

import type { AppData, UiErrorLike } from "../../data";
import { commandEffect, TasksCommandRefused, type TasksCommandName } from "./model/commands";

type Command<N extends TasksCommandName> = UiCommand & { readonly command: N };
export type ResultOf<N extends TasksCommandName> =
  Extract<UiCommandResult, { command: N }> extends { result: infer R } ? R : null;

/** A sent operation's end, as the journal settled it. */
export type Operated<R> =
  | { readonly state: "done"; readonly result: R | null }
  | { readonly state: "failed"; readonly error: UiErrorLike }
  /** Sent, outcome unknown: settled from the server's receipt, never resent by itself. */
  | { readonly state: "unresolved" };

/** A failure as Tasks shows it: the server's or facade's class, code and message. */
export function failureOf(error: unknown): UiErrorLike {
  if (error instanceof TasksCommandRefused) {
    return { class: "input", code: "tasks.refused", message: error.message };
  }
  if (typeof error === "object" && error !== null && "error" in error) {
    const inner = error.error;
    if (
      typeof inner === "object" &&
      inner !== null &&
      "class" in inner &&
      "code" in inner &&
      "message" in inner &&
      typeof inner.class === "string" &&
      typeof inner.code === "string" &&
      typeof inner.message === "string"
    ) {
      return {
        class: inner.class as UiErrorLike["class"],
        code: inner.code,
        message: inner.message,
      };
    }
  }
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return { class: "unavailable", code: error.code, message: error.message };
  }
  return {
    class: "internal",
    code: "internal",
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Every Tasks request goes through here: the command must be in the Tasks
 * tables (`model/commands.ts`), reads go to `data.call` and writes to the
 * operation journal (`data.mutate`), so an offline machine refuses a write
 * before anything is recorded and nothing is queued for replay.
 */
export class TasksClient {
  constructor(private readonly source: AppData | null) {}

  private get data(): AppData {
    if (!this.source) throw new TasksCommandRefused("Tasks needs the app's data layer.");
    return this.source;
  }

  async read<N extends TasksCommandName>(
    machineId: string,
    command: Command<N>,
  ): Promise<ResultOf<N>> {
    if (commandEffect(command) !== "read") {
      throw new TasksCommandRefused(`${command.command} changes state; use operate.`);
    }
    const result = await this.data.call(machineId, { command, expected: null });
    return unwrap(command.command as N, result);
  }

  async operate<N extends TasksCommandName>(
    machineId: string,
    command: Command<N>,
  ): Promise<Operated<ResultOf<N>>> {
    if (commandEffect(command) !== "mutate") {
      throw new TasksCommandRefused(`${command.command} is a read; use read.`);
    }
    const outcome = await this.data.mutate(machineId, command);
    switch (outcome.state) {
      case "succeeded":
        return {
          state: "done",
          result: outcome.result ? unwrap(command.command as N, outcome.result) : null,
        };
      case "failed":
        return { state: "failed", error: outcome.error };
      case "unresolved":
        return { state: "unresolved" };
    }
  }
}

function unwrap<N extends TasksCommandName>(name: N, result: UiCommandResult): ResultOf<N> {
  if (result.command !== name) {
    throw new Error(`${name} answered as ${result.command}.`);
  }
  return ("result" in result ? result.result : null) as ResultOf<N>;
}
