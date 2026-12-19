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
 * the app registers none. To share state, `layer` and `layerLifecycle` can both use one layer.
 */
export const layer = Layer.succeed(
  PlatformConnectionSource.PlatformConnectionSource,
  PlatformConnectionSource.PlatformConnectionSource.of({ registrations: Stream.empty }),
);

/**
 * The follower's own work once the environment registry exists, such as compatibility after a
 * fresh session and suspension across background and resume (section 5.2). Nothing until then.
 */
export const layerLifecycle: Layer.Layer<never> = Layer.empty;

/**
 * Every wakeup client-runtime acts on: network path changes, and the app's return to the
 * foreground. The follower drives the second from the native resume events once each listener is
 * bound again; until then it comes from AppState, as upstream's did.
 */
export const connectionWakeups = (
  networkPathChanges: Stream.Stream<Wakeups.ConnectionWakeup>,
): Stream.Stream<Wakeups.ConnectionWakeup> => Stream.merge(applicationWakeups, networkPathChanges);

const applicationWakeups: Stream.Stream<Wakeups.ConnectionWakeup> = Stream.callback<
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
