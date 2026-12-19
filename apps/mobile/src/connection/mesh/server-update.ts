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
 * Starts the update and answers the running status the server answered with, failing unless it
 * runs: a refusal names why, and the status it answered with is read again by whoever shows it.
 */
export const requestServerUpdate = (run: () => Promise<ExchangeAnswer>) =>
  askServerUpdate(run).pipe(
    Effect.filterOrFail(
      serverUpdateRunning,
      (view) =>
        new ServerUpdateNotStartedError({
          code:
            view._tag === "status"
              ? "update_refused"
              : view._tag === "notAllowed"
                ? "update_forbidden"
                : view.code,
        }),
    ),
  );

/**
 * Asks that may fail in a row while an update runs, the restart among them, before it is given up
 * on: two minutes and more, as each failed dial takes up to its own bound too.
 */
export const SERVER_UPDATE_MISSES = 40;

/** The machine will not answer this phone on the route again: following it any longer is moot. */
const definitive = (view: ServerUpdateView) =>
  view._tag === "notAllowed" || (view._tag === "unanswered" && view.code === "denied");

/** What one ask shows, and how many asks in a row went unanswered since, or none once it ended. */
type Page = readonly [ReadonlyArray<ServerUpdateView>, Option.Option<number>];

/**
 * Asked once (or from `started`, the running status a request answered, as the server may restart
 * before the next ask), then every few seconds while an update runs. A failed ask keeps the last
 * answer, up to `SERVER_UPDATE_MISSES` in a row, unless the machine refuses this phone for good.
 */
export const followServerUpdate = <R>(
  ask: Effect.Effect<ServerUpdateView, never, R>,
  /**
   * Runs once when an update this followed ends, however it ended, and when the first answer
   * names a version other than `refusedVersion` (the one its session refused): updated meanwhile.
   */
  ended: Effect.Effect<void, never, R>,
  options: { readonly started?: ServerUpdateView; readonly refusedVersion?: string } = {},
): Stream.Stream<ServerUpdateView, never, R> => {
  const following = (view: ServerUpdateView): Page => [
    [view],
    serverUpdateRunning(view) ? Option.some(0) : Option.none(),
  ];
  const { started, refusedVersion } = options;
  const updatedMeanwhile = (view: ServerUpdateView) =>
    view._tag === "status" &&
    !serverUpdateRunning(view) &&
    refusedVersion !== undefined &&
    refusedVersion !== "" &&
    view.status.version !== refusedVersion;
  // An ask the app's return to the foreground cancelled is asked once more, after it settled.
  const firstAsk = ask.pipe(
    Effect.filterOrElse(
      (view) => view._tag !== "unanswered" || view.code !== "cancelled",
      () => Effect.sleep(SERVER_UPDATE_POLL_INTERVAL).pipe(Effect.andThen(ask)),
    ),
  );
  const first =
    started !== undefined && serverUpdateRunning(started)
      ? Effect.succeed(following(started))
      : firstAsk.pipe(
          Effect.tap((view) => (updatedMeanwhile(view) ? ended : Effect.void)),
          Effect.map(following),
        );
  return Stream.paginate<number | null, ServerUpdateView, never, R>(null, (misses) => {
    if (misses === null) return first;
    return Effect.sleep(SERVER_UPDATE_POLL_INTERVAL).pipe(
      Effect.andThen(ask),
      Effect.flatMap((view) => {
        if (serverUpdateRunning(view)) return Effect.succeed(following(view));
        if (view._tag !== "status" && !definitive(view) && misses + 1 < SERVER_UPDATE_MISSES) {
          return Effect.succeed<Page>([[], Option.some(misses + 1)]);
        }
        return ended.pipe(Effect.as<Page>([[view], Option.none()]));
      }),
    );
  });
};
