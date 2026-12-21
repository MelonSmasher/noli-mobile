import type { Wakeups } from "@noli/client-runtime/connection";
import { PlatformConnectionSource } from "@noli/client-runtime/platform";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import Constants from "expo-constants";
import { AppState } from "react-native";

import { mobileApplicationActiveWakeup } from "../app-state-wakeups";
import * as Follower from "./follower";
import { liveMeshNative } from "./native-live";
import * as Store from "./store";

/**
 * Where Noli Mesh plugs into the connection platform (section 5.2 of .noli-port/PORT-PLAN.md). The
 * source stays empty: the follower (`layerLifecycle`) applies every complete snapshot to the
 * registry itself, so one writer orders them and it can act on each once it is installed.
 */
export const layer = Layer.succeed(
  PlatformConnectionSource.PlatformConnectionSource,
  PlatformConnectionSource.PlatformConnectionSource.of({ registrations: Stream.empty }),
);

const layerStore = Layer.effect(Follower.MeshMachineStoreService, Store.make());

/** The Mesh route follower, once the environment registry exists. */
export const layerLifecycle = Layer.effect(
  Follower.MeshFollowerService,
  Follower.make({ clientVersion: Constants.expoConfig?.version ?? "0.0.0" }),
).pipe(
  Layer.provide(
    Layer.mergeAll(layerStore, Layer.succeed(Follower.MeshNativeClient, liveMeshNative)),
  ),
);

/**
 * Every wakeup client-runtime acts on: network path changes, and the app's return to the
 * foreground. A Mesh registration stays suspended until the follower's fresh session after the
 * native resume, so an AppState wakeup before that reaches no Mesh machine.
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
