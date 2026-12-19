import { PlatformConnectionSource } from "@noli/client-runtime/platform";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/**
 * Where Noli Mesh plugs into the connection platform (section 5.2 of .noli-port/PORT-PLAN.md):
 * each emission is the whole set of paired machines' `mesh:<instanceId>` registrations. The Mesh
 * route follower replaces this module; until then the app registers no environment.
 */
export const layer = Layer.succeed(
  PlatformConnectionSource.PlatformConnectionSource,
  PlatformConnectionSource.PlatformConnectionSource.of({ registrations: Stream.empty }),
);
