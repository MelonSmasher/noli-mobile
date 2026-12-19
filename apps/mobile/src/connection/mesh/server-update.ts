import { MeshUpdateStatus, meshUpdateRunning } from "@noli/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { ExchangeAnswer } from "./session";

/**
 * A paired server's own update, asked over `exchange()` (`GET`/`POST /api/mesh/update`), as section
 * 8 of .noli-port/PORT-PLAN.md has it. The `mesh.*` update RPCs need a scope Mesh sessions never get.
 */
export type ServerUpdateView =
  | { readonly _tag: "status"; readonly status: MeshUpdateStatus }
  /** 403: this phone's pairing may only chat there. 404: a server without the route. */
  | { readonly _tag: "notAllowed" }
  /** No answer it could read: offline, denied, a server error, or an unreadable body. */
  | { readonly _tag: "unanswered"; readonly code: string };

/**
 * An update this phone asked for did not start: `update_refused` (the server answered why),
 * `update_forbidden` (403 or 404), or the native module's code when the server did not answer.
 */
export class ServerUpdateNotStartedError extends Schema.TaggedError<ServerUpdateNotStartedError>()(
  "ServerUpdateNotStartedError",
  { code: Schema.String },
) {}

// Often enough to follow each step of an update, rarely enough to cost nothing while it downloads.
export const SERVER_UPDATE_POLL_INTERVAL = "3 seconds";

const decodeStatus = Schema.decodeUnknownOption(Schema.fromJsonString(MeshUpdateStatus));

/** A `GET` answers 200; a `POST` 202 when the update runs and 409 when it did not start. */
export function readServerUpdate(answer: ExchangeAnswer): ServerUpdateView {
  if (answer.status === 403 || answer.status === 404) return { _tag: "notAllowed" };
  if (answer.status !== 200 && answer.status !== 202 && answer.status !== 409) {
    return { _tag: "unanswered", code: `http_${answer.status}` };
  }
  return Option.match(decodeStatus(answer.body), {
    onNone: () => ({ _tag: "unanswered", code: "malformed" }),
    onSome: (status) => ({ _tag: "status", status }),
  });
}

const codeOf = (error: unknown): string =>
  typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : "internal";

/** One exchange, a rejection kept as the native module's code. */
export const askServerUpdate = (
  run: () => Promise<ExchangeAnswer>,
): Effect.Effect<ServerUpdateView> =>
  Effect.tryPromise({ try: run, catch: codeOf }).pipe(
    Effect.match({
      onFailure: (code): ServerUpdateView => ({ _tag: "unanswered", code }),
      onSuccess: readServerUpdate,
    }),
  );

export const serverUpdateRunning = (view: ServerUpdateView): boolean =>
  view._tag === "status" && meshUpdateRunning(view.status);

/** The server can start an update now. */
export const serverUpdateOffered = (view: ServerUpdateView): boolean =>
  view._tag === "status" &&
  view.status.canUpdate &&
  view.status.offer !== undefined &&
  !meshUpdateRunning(view.status);

/**
 * Starts the update, failing unless the server answered that it runs: a refusal names why, and
 * the status it answered with is read again by whoever shows it.
 */
export const requestServerUpdate = (run: () => Promise<ExchangeAnswer>) =>
  askServerUpdate(run).pipe(
    Effect.flatMap((view) =>
      serverUpdateRunning(view)
        ? Effect.void
        : Effect.fail(
            new ServerUpdateNotStartedError({
              code:
                view._tag === "status"
                  ? "update_refused"
                  : view._tag === "notAllowed"
                    ? "update_forbidden"
                    : view.code,
            }),
          ),
    ),
  );

type Page = readonly [ReadonlyArray<ServerUpdateView>, Option.Option<ServerUpdateView>];

/**
 * Asked once, then again every few seconds while an update runs, until it ends. An ask that fails
 * meanwhile keeps the last answer: the server restarts as part of its update. `ended` runs once
 * when an update this followed ends, however it ended: the machine is asked for a session again.
 */
export const followServerUpdate = <R>(
  ask: Effect.Effect<ServerUpdateView, never, R>,
  ended: Effect.Effect<void, never, R>,
): Stream.Stream<ServerUpdateView, never, R> =>
  Stream.paginate<ServerUpdateView | null, ServerUpdateView, never, R>(null, (last) => {
    if (last === null) {
      return ask.pipe(
        Effect.map((view): Page => [
          [view],
          serverUpdateRunning(view) ? Option.some(view) : Option.none(),
        ]),
      );
    }
    return Effect.sleep(SERVER_UPDATE_POLL_INTERVAL).pipe(
      Effect.andThen(ask),
      Effect.flatMap((view) => {
        if (view._tag !== "status") return Effect.succeed<Page>([[], Option.some(last)]);
        if (serverUpdateRunning(view)) return Effect.succeed<Page>([[view], Option.some(view)]);
        return ended.pipe(Effect.as<Page>([[view], Option.none()]));
      }),
    );
  });
