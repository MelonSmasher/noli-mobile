import type {
  StreamEvent,
  StreamRequest,
  TerminalItem,
  UiCommand,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";

import type {
  ClientCall,
  OpenStreamOptions,
  StreamCheckpoint,
} from "../../../../modules/noli-runtime/src/client";
import type { TerminalTransport } from "../../../../modules/noli-runtime/src/terminal";

/**
 * The data layer's terminal surface (`call`, `streams.open`) backed by a
 * scripted server, for tests: it opens PTYs, records every command, holds
 * writes until released (so tests can count what is in flight), refuses
 * chosen writes, and pushes stream items the way the facade delivers them
 * (decoded, with a checkpoint per items envelope).
 */

export const RAW = { canonical: false, echo: false, echo_erase: false, erase: 0x7f };
export const KERNEL = { canonical: true, echo: true, echo_erase: true, erase: 0x7f };
export const PASSWORD = { canonical: true, echo: false, echo_erase: true, erase: 0x7f };

type Discipline = typeof RAW;

export interface Failure {
  readonly class: string;
  readonly code: string;
  readonly message: string;
}

/** A failure shaped like the facade's `ClientError` (its UiError under `error`). */
export function clientError(failure: Failure): Error {
  return Object.assign(new Error(`${failure.code}: ${failure.message}`), {
    code: "client_error",
    error: failure,
  });
}

interface PendingWrite {
  readonly terminalId: string;
  readonly sequence: number;
  readonly data: number[];
  release(): void;
  fail(failure: Failure): void;
}

export interface OpenedStream {
  readonly request: StreamRequest;
  readonly from: StreamCheckpoint | null;
  readonly options: OpenStreamOptions;
  closed: boolean;
}

export class FakeTerminalServer implements TerminalTransport {
  readonly serverId = "server-1";
  readonly commands: UiCommand[] = [];
  readonly streamsOpened: OpenedStream[] = [];
  /** Writes awaiting `releaseWrites`, in arrival order. */
  readonly pending: PendingWrite[] = [];
  /** Admitted input per PTY, in sequence order (what reached the shell). */
  readonly admitted = new Map<string, number[]>();
  /** Sequences to refuse once with this failure. */
  readonly refuse = new Map<number, Failure>();
  /** Fails the next open of a terminal stream. */
  openFailure: Failure | null = null;
  /** Fails the next `terminal.open`. */
  terminalOpenFailure: Failure | null = null;
  /** Holds writes until released; otherwise they are admitted at once. */
  holdWrites = false;
  maxInFlight = 0;
  maxInFlightBytes = 0;
  shellMark: string | null = "secret";
  private terminals = 0;
  private accepted = new Map<string, number>();
  private offsets = new Map<string, number>();

  readonly streams = {
    open: async (_machineId: string, request: StreamRequest, options: OpenStreamOptions) => {
      if (this.openFailure) {
        const failure = this.openFailure;
        this.openFailure = null;
        throw clientError(failure);
      }
      const stream: OpenedStream = { request, from: options.from ?? null, options, closed: false };
      this.streamsOpened.push(stream);
      return {
        close: () => {
          stream.closed = true;
        },
      };
    },
  };

  async call(_machineId: string, call: ClientCall): Promise<UiCommandResult> {
    const command = call.command;
    this.commands.push(command);
    switch (command.command) {
      case "terminal.open": {
        if (this.terminalOpenFailure) {
          const failure = this.terminalOpenFailure;
          this.terminalOpenFailure = null;
          throw clientError(failure);
        }
        const id = `term-${++this.terminals}`;
        this.accepted.set(id, 0);
        this.offsets.set(id, 0);
        this.admitted.set(id, []);
        return {
          command: "terminal.open",
          result: { terminal_id: id, shell_mark: this.shellMark },
        } as UiCommandResult;
      }
      case "terminal.write":
        return this.write(command.terminal_id, command.sequence, command.data);
      case "terminal.interrupt": {
        // An interrupt fences every lower frame: those still held are discarded.
        for (const write of this.pending.splice(0))
          write.fail({ class: "conflict", code: "terminal.sequence", message: "fenced" });
        this.accepted.set(command.terminal_id, command.sequence);
        return {
          command: "terminal.interrupt",
          result: { sequence: command.sequence },
        } as UiCommandResult;
      }
      case "terminal.read":
        return {
          command: "terminal.read",
          result: {
            data: "",
            exited: false,
            input_sequence: this.accepted.get(command.terminal_id) ?? 0,
            offset: command.after ?? 0,
          },
        } as UiCommandResult;
      case "terminal.resize":
      case "terminal.close":
        return { command: command.command, result: null } as unknown as UiCommandResult;
      default:
        throw clientError({ class: "input", code: "command.unknown", message: command.command });
    }
  }

  private write(terminalId: string, sequence: number, data: number[]): Promise<UiCommandResult> {
    const refused = this.refuse.get(sequence);
    if (refused) {
      this.refuse.delete(sequence);
      return Promise.reject(clientError(refused));
    }
    const admit = () => {
      const accepted = this.accepted.get(terminalId) ?? 0;
      if (sequence === accepted + 1) {
        this.accepted.set(terminalId, sequence);
        this.admitted.get(terminalId)!.push(sequence);
      }
      return {
        command: "terminal.write",
        result: { sequence: this.accepted.get(terminalId)! },
      } as UiCommandResult;
    };
    if (!this.holdWrites) return Promise.resolve(admit());
    const { promise, resolve, reject } = Promise.withResolvers<UiCommandResult>();
    this.pending.push({
      terminalId,
      sequence,
      data,
      release: () => resolve(admit()),
      fail: (failure) => reject(clientError(failure)),
    });
    this.maxInFlight = Math.max(this.maxInFlight, this.pending.length);
    this.maxInFlightBytes = Math.max(
      this.maxInFlightBytes,
      this.pending.reduce((sum, write) => sum + write.data.length, 0),
    );
    return promise;
  }

  /** Admits held writes, lowest first. */
  releaseWrites(count = Infinity): void {
    const released = this.pending.splice(0, count).sort((a, b) => a.sequence - b.sequence);
    for (const write of released) write.release();
  }

  /** Every input byte the shell received, in order. */
  received(terminalId: string): string {
    return this.commands
      .filter(
        (command): command is Extract<UiCommand, { command: "terminal.write" }> =>
          command.command === "terminal.write" && command.terminal_id === terminalId,
      )
      .filter((command) => this.admitted.get(terminalId)!.includes(command.sequence))
      .sort((a, b) => a.sequence - b.sequence)
      .filter((command, index, all) => index === 0 || all[index - 1]!.sequence !== command.sequence)
      .map((command) => new TextDecoder().decode(Uint8Array.from(command.data)))
      .join("");
  }

  get live(): OpenedStream {
    const stream = this.streamsOpened.filter((candidate) => !candidate.closed).at(-1);
    if (!stream) throw new Error("No open terminal stream.");
    return stream;
  }

  /** Delivers stream items on the newest open stream. */
  emit(items: TerminalItem[], stream = this.live): void {
    const terminalId = stream.request.stream === "terminal" ? stream.request.terminal_id : "";
    const last = [...items].reverse().find((item) => "offset" in item);
    const offset = last && "offset" in last ? last.offset : (this.offsets.get(terminalId) ?? 0);
    this.offsets.set(terminalId, offset);
    const event: StreamEvent = {
      kind: "items",
      items: items.map((item) => ({ stream: "terminal", item })),
    };
    void stream.options.onEnvelope({
      machineId: "machine-1",
      streamId: "1",
      event,
      checkpoint: { server_id: this.serverId, after: String(offset) },
    });
  }

  /** Ends the newest open stream. */
  end(event: Extract<StreamEvent, { kind: "ended" | "interrupted" }>, stream = this.live): void {
    stream.closed = event.kind === "ended";
    void stream.options.onEnvelope({
      machineId: "machine-1",
      streamId: "1",
      event,
      checkpoint: null,
    });
  }

  /** Output ending at `offset` whose fence covers input through `fence`. */
  static output(
    data: string,
    offset: number,
    fence = 0,
    discipline: Discipline = KERNEL,
  ): TerminalItem {
    return { type: "output", data, offset, echo_fence: fence, discipline };
  }

  static input(
    accepted: number,
    settled = accepted,
    discipline: Discipline = KERNEL,
    muted = 0,
  ): TerminalItem {
    return { type: "input", accepted, delivered: accepted, settled, muted, discipline };
  }
}
