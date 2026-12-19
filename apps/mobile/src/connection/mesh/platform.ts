import type { Wakeups } from "@noli/client-runtime/connection";
import { PlatformConnectionSource } from "@noli/client-runtime/platform";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { AppState } from "react-native";

import { mobileApplicationActiveWakeup } from "../app-state-wakeups";

/**
 * Where Noli Mesh plugs into the connection platform (section 5.2 of .noli-port/PORT-PLAN.md). The
 * Mesh route follower replaces this module and `./machines.ts`, keeping their exports. Each
 * emission here is the whole set of paired machines' `mesh:<instanceId>` registrations; until then
 * the app registers none.
 */
export const layer = Layer.succeed(
  PlatformConnectionSource.PlatformConnectionSource,
  PlatformConnectionSource.PlatformConnectionSource.of({ registrations: Stream.empty }),
);

/**
 * When client-runtime retries after the app returns. The follower drives these from the native
 * resume events once each listener is bound again; until then they come from AppState, as
 * upstream's did.
 */
export const applicationWakeups: Stream.Stream<Wakeups.ConnectionWakeup> = Stream.callback<
  "application-active-probe" | "application-active-long"
>((queue) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      let backgroundedAtMs = AppState.currentState === "background" ? nowMs : null;
      return AppState.addEventListener("change", (state) => {
        if (state === "background") {
          backgroundedAtMs = Date.now();
          return;
        }
        if (state === "active") {
          const wakeup = mobileApplicationActiveWakeup(backgroundedAtMs, Date.now());
          if (wakeup !== null) Queue.offerUnsafe(queue, wakeup);
          backgroundedAtMs = null;
        }
      });
    }),
    (subscription) => Effect.sync(() => subscription.remove()),
  ).pipe(Effect.asVoid),
);
