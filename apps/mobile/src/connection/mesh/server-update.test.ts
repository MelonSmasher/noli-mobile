import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  askServerUpdate,
  followServerUpdate,
  readServerUpdate,
  requestServerUpdate,
  SERVER_UPDATE_MISSES,
  SERVER_UPDATE_POLL_INTERVAL,
  type ServerUpdateView,
  serverUpdateOffered,
} from "./server-update";

const answer = (status: number, fields?: Record<string, unknown>) => ({
  status,
  body: fields === undefined ? "" : JSON.stringify({ v: 1, version: "0.2.0", ...fields }),
});
const running = { canUpdate: true, attempt: { phase: "downloading", to: "0.2.1" } };
const offer = { canUpdate: true, offer: { version: "0.2.1" } };
const view = (fields: Record<string, unknown>) => readServerUpdate(answer(200, fields));
const rejected = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));

describe("readServerUpdate", () => {
  it("reads the status a GET, a started POST and a refused POST answer with", () => {
    for (const status of [200, 202, 409]) {
      expect(readServerUpdate(answer(status, offer))).toEqual({
        _tag: "status",
        status: { v: 1, version: "0.2.0", ...offer },
      });
    }
    expect(serverUpdateOffered(view(offer))).toBe(true);
    expect(serverUpdateOffered(view({ ...offer, canUpdate: false, reason: "desktop" }))).toBe(
      false,
    );
    expect(serverUpdateOffered(view({ ...offer, ...running }))).toBe(false);
  });

  it("tells a pairing that may not update apart from an answer it cannot read", () => {
    // 403: a chat-only grant. 404: a forwarded stream, or a server without the route.
    expect(readServerUpdate(answer(403))).toEqual({ _tag: "notAllowed" });
    expect(readServerUpdate(answer(404))).toEqual({ _tag: "notAllowed" });
    expect(readServerUpdate(answer(500))).toEqual({ _tag: "unanswered", code: "http_500" });
    expect(readServerUpdate({ status: 200, body: "{" })).toEqual({
      _tag: "unanswered",
      code: "malformed",
    });
  });
});

describe("requestServerUpdate", () => {
  it.effect("succeeds only when the server answers that its update runs", () =>
    Effect.gen(function* () {
      yield* requestServerUpdate(() => Promise.resolve(answer(202, running)));
      const codeOf = (run: () => Promise<{ status: number; body: string }>) =>
        requestServerUpdate(run).pipe(
          Effect.flip,
          Effect.map((error) => error.code),
        );
      expect(yield* codeOf(() => Promise.resolve(answer(409, offer)))).toBe("update_refused");
      expect(yield* codeOf(() => Promise.resolve(answer(403)))).toBe("update_forbidden");
      // An unanswered request keeps the native code, so the user reads why.
      expect(yield* codeOf(rejected("unavailable"))).toBe("unavailable");
    }),
  );
});

/** Answers the scripted views in turn, the last again once they run out, counting each ask. */
const scripted = (
  views: ReadonlyArray<ServerUpdateView>,
  options?: Parameters<typeof followServerUpdate>[2],
) =>
  Effect.gen(function* () {
    const asked = yield* Ref.make(0);
    const ended = yield* Ref.make(0);
    const ask = Ref.getAndUpdate(asked, (n) => n + 1).pipe(
      Effect.map((n) => views[Math.min(n, views.length - 1)]!),
    );
    return {
      asked,
      ended,
      follow: followServerUpdate(
        ask,
        Ref.update(ended, (n) => n + 1),
        options,
      ),
    };
  });

describe("followServerUpdate", () => {
  it.effect("asks once when no update runs, and asks the machine for nothing more", () =>
    Effect.gen(function* () {
      const { asked, ended, follow } = yield* scripted([view(offer)]);
      expect(yield* Stream.runCollect(follow)).toEqual([view(offer)]);
      yield* TestClock.adjust("1 minute");
      expect(yield* Ref.get(asked)).toBe(1);
      expect(yield* Ref.get(ended)).toBe(0);
    }),
  );

  it.effect("follows a running update through its restart, then asks for a session once", () =>
    Effect.gen(function* () {
      const restarting = view({ canUpdate: true, attempt: { phase: "restarting", to: "0.2.1" } });
      const updated = readServerUpdate({
        status: 200,
        body: JSON.stringify({ v: 1, version: "0.2.1", canUpdate: true }),
      });
      const offline = yield* askServerUpdate(rejected("unavailable"));
      const { asked, ended, follow } = yield* scripted([
        view(running),
        restarting,
        offline,
        offline,
        updated,
      ]);
      const fiber = yield* Effect.forkChild(Stream.runCollect(follow));
      for (let poll = 0; poll < 4; poll++) yield* TestClock.adjust(SERVER_UPDATE_POLL_INTERVAL);
      // The asks the restart left unanswered show nothing: the last answer stands until it ends.
      expect(yield* Fiber.join(fiber)).toEqual([view(running), restarting, updated]);
      expect(yield* Ref.get(asked)).toBe(5);
      expect(yield* Ref.get(ended)).toBe(1);
      yield* TestClock.adjust("1 minute");
      expect(yield* Ref.get(asked)).toBe(5);
    }),
  );

  it.effect("ends at an update that failed, which is asked for a session all the same", () =>
    Effect.gen(function* () {
      const failed = view({ canUpdate: true, attempt: { phase: "failed", to: "0.2.1" } });
      const { ended, follow } = yield* scripted([view(running), failed]);
      const fiber = yield* Effect.forkChild(Stream.runCollect(follow));
      yield* TestClock.adjust(SERVER_UPDATE_POLL_INTERVAL);
      const exit = yield* Fiber.await(fiber);
      expect(exit).toEqual(Exit.succeed([view(running), failed]));
      expect(yield* Ref.get(ended)).toBe(1);
    }),
  );

  it.effect("follows an update it started even when the server is already restarting", () =>
    Effect.gen(function* () {
      const offline = yield* askServerUpdate(rejected("unavailable"));
      const updated = view({ canUpdate: true });
      const started = readServerUpdate(answer(202, running));
      const { asked, ended, follow } = yield* scripted([offline, updated], { started });
      const fiber = yield* Effect.forkChild(Stream.runCollect(follow));
      for (let poll = 0; poll < 2; poll++) yield* TestClock.adjust(SERVER_UPDATE_POLL_INTERVAL);
      expect(yield* Fiber.join(fiber)).toEqual([started, updated]);
      expect(yield* Ref.get(asked)).toBe(2);
      expect(yield* Ref.get(ended)).toBe(1);
    }),
  );

  it.effect("stops following a machine that refuses this phone, or never answers again", () =>
    Effect.gen(function* () {
      const forbidden = readServerUpdate(answer(403));
      const refusing = yield* scripted([view(running), forbidden]);
      const refused = yield* Effect.forkChild(Stream.runCollect(refusing.follow));
      yield* TestClock.adjust(SERVER_UPDATE_POLL_INTERVAL);
      expect(yield* Fiber.join(refused)).toEqual([view(running), forbidden]);
      expect(yield* Ref.get(refusing.ended)).toBe(1);

      const offline = yield* askServerUpdate(rejected("unavailable"));
      const gone = yield* scripted([view(running), offline]);
      const given = yield* Effect.forkChild(Stream.runCollect(gone.follow));
      for (let poll = 0; poll < SERVER_UPDATE_MISSES; poll++) {
        yield* TestClock.adjust(SERVER_UPDATE_POLL_INTERVAL);
      }
      expect(yield* Fiber.join(given)).toEqual([view(running), offline]);
      expect(yield* Ref.get(gone.asked)).toBe(SERVER_UPDATE_MISSES + 1);
      expect(yield* Ref.get(gone.ended)).toBe(1);
    }),
  );

  it.effect("asks for a session when the machine was updated meanwhile, and not otherwise", () =>
    Effect.gen(function* () {
      // `view` answers version 0.2.0: refused as 0.1.9, it was updated while nobody watched.
      const updated = yield* scripted([view({ canUpdate: true })], { refusedVersion: "0.1.9" });
      yield* Stream.runCollect(updated.follow);
      expect(yield* Ref.get(updated.ended)).toBe(1);

      const same = yield* scripted([view(offer)], { refusedVersion: "0.2.0" });
      yield* Stream.runCollect(same.follow);
      // A refusal that named no version says nothing about one.
      const unnamed = yield* scripted([view(offer)], { refusedVersion: "" });
      yield* Stream.runCollect(unnamed.follow);
      expect(yield* Ref.get(same.ended)).toBe(0);
      expect(yield* Ref.get(unnamed.ended)).toBe(0);
    }),
  );

  it.effect("asks once more when the return to the foreground cancelled the first ask", () =>
    Effect.gen(function* () {
      const cancelled = yield* askServerUpdate(rejected("cancelled"));
      const { asked, follow } = yield* scripted([cancelled, view(offer)]);
      const fiber = yield* Effect.forkChild(Stream.runCollect(follow));
      yield* TestClock.adjust(SERVER_UPDATE_POLL_INTERVAL);
      expect(yield* Fiber.join(fiber)).toEqual([view(offer)]);
      expect(yield* Ref.get(asked)).toBe(2);
    }),
  );
});
