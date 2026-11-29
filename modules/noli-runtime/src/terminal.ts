import type {
  StreamEvent,
  StreamRequest,
  UiCommand,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";
import type { TerminalHost } from "@melonsmasher/noli-presentation/terminal";

import type { ClientCall, OpenStreamOptions, StreamCheckpoint } from "./client";

/**
 * The terminal transport: Noli's shared `TerminalSession`
 * (@melonsmasher/noli-presentation/terminal, the desktop's session) over the
 * Rust client facade, through the app's data layer (`useAppData().call` and
 * `.streams.open`), which owns the facade's one
 * consumer cursor and the per-server stream cap.
 *
 * What this adapter adds to the data layer:
 * - Terminal commands go through `call`, never the operation journal: input
 *   is ephemeral by design (the facade refuses to admit it), and nothing
 *   here stores, logs or replays input or output.
 * - The facade resumes a durable stream only from a checkpoint naming the
 *   server its position belongs to (`stream.after_requires_checkpoint`), so
 *   the session's `after: <rendered offset>` becomes `from: {server_id,
 *   after}` with the server id of the stream's last checkpoint. A stream
 *   reopened on another server (reset or reinstalled) starts over with a
 *   `reset`, as the session expects.
 * - A server without `terminal.stream` is refused locally by the facade
 *   (`feature.unsupported`); the session learns it the way desktop does,
 *   as a stream that ended with `terminal.stream_unsupported`, and falls
 *   back to polling with the old-server notice.
 * - Failures reach the session as errors carrying the contract `class` and
 *   `code`, so transport loss reconnects and anything else is final.
 */

/** What the adapter needs of the data layer (its `AppData` satisfies it). */
export interface TerminalTransport {
  call(machineId: string, call: ClientCall): Promise<UiCommandResult>;
  readonly streams: {
    open(
      machineId: string,
      request: StreamRequest,
      options: OpenStreamOptions,
    ): Promise<{ close(): void }>;
  };
}

/** Error classes the session retries (`TerminalSession.recoverable`). */
const RECOVERABLE_MESH_CODES: Readonly<Record<string, true>> = {
  offline: true,
  unavailable: true,
  not_started: true,
  busy: true,
};

/** An Error as the session reads failures: the contract `class` and `code` on it. */
export class TerminalFailure extends Error {
  readonly class: string;

  constructor(
    errorClass: string,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "UiError";
    this.class = errorClass;
  }
}

/**
 * The contract failure an error stands for. The facade's `ClientError`
 * carries its UiError as `error`; a runtime `MeshError` (`offline`,
 * `unavailable`, `cancelled`, …) carries only a code: the connection-level
 * ones are transport failures the session waits out, the rest are final.
 */
export function toTerminalFailure(error: unknown): TerminalFailure {
  if (error instanceof TerminalFailure) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (typeof error === "object" && error !== null) {
    if ("error" in error && typeof error.error === "object" && error.error !== null) {
      const inner = error.error;
      if (
        "class" in inner &&
        "code" in inner &&
        typeof inner.class === "string" &&
        typeof inner.code === "string"
      ) {
        return new TerminalFailure(inner.class, inner.code, message);
      }
    }
    if ("code" in error && typeof error.code === "string") {
      if ("class" in error && typeof error.class === "string") {
        return new TerminalFailure(error.class, error.code, message);
      }
      return RECOVERABLE_MESH_CODES[error.code]
        ? new TerminalFailure("transport", `mesh.${error.code}`, message)
        : new TerminalFailure("internal", `mesh.${error.code}`, message);
    }
  }
  return new TerminalFailure("internal", "terminal.client", message);
}

interface OpenStream {
  readonly close: () => void;
}

/**
 * A `TerminalHost` over `transport`. One host serves every terminal of the
 * app: stream numbers are local, and each terminal's server id is learned
 * from its own stream's checkpoints.
 */
export function createTerminalHost(transport: TerminalTransport): TerminalHost {
  const streams = new Map<number, OpenStream>();
  /** The server id of each terminal's latest checkpoint, for resuming. */
  const servers = new Map<string, string>();
  let nextStream = 1;

  const call = async (machineId: string, command: UiCommand) => {
    try {
      return await transport.call(machineId, { command });
    } catch (error) {
      throw toTerminalFailure(error);
    }
  };

  return {
    call: call as TerminalHost["call"],
    async open(machineId, request, handler, failed) {
      let from: StreamCheckpoint | null = null;
      let opened = request;
      if (request.stream === "terminal") {
        const server = servers.get(request.terminal_id);
        if (request.after !== null && request.after !== undefined && server !== undefined) {
          from = { server_id: server, after: String(request.after) };
        }
        // Without a known server the stream starts over with a `reset`.
        opened = { ...request, after: null };
      }
      const terminalId = request.stream === "terminal" ? request.terminal_id : null;
      try {
        const handle = await transport.streams.open(machineId, opened, {
          from,
          onEnvelope(envelope) {
            if (terminalId !== null && envelope.checkpoint) {
              servers.set(terminalId, envelope.checkpoint.server_id);
            }
            handler(envelope.event);
          },
          // The client stopped or this runtime's consumer went away after the
          // stream opened: it ends as a lost connection, which the session
          // reopens from where it left off.
          onStopped(error) {
            handler({
              kind: "ended",
              end: {
                reason: "failed",
                error: {
                  class: "transport",
                  code: `mesh.${error.code}`,
                  message: error.message,
                  correlation_id: "",
                  retry: { kind: "now" },
                },
              },
            } as StreamEvent);
          },
        });
        const id = nextStream++;
        streams.set(id, { close: () => handle.close() });
        return id;
      } catch (error) {
        const failure = toTerminalFailure(error);
        if (request.stream === "terminal" && failure.code === "feature.unsupported") {
          handler({
            kind: "ended",
            end: {
              reason: "failed",
              error: {
                class: failure.class,
                code: "terminal.stream_unsupported",
                message: failure.message,
              },
            },
          } as StreamEvent);
          return null;
        }
        failed?.(failure);
        return null;
      }
    },
    close(_machineId, streamId) {
      const stream = streams.get(streamId);
      streams.delete(streamId);
      stream?.close();
    },
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (handle) => clearTimeout(handle as Parameters<typeof clearTimeout>[0]),
    now: () => performance.now(),
  };
}
