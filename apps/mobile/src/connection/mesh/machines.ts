import type { EnvironmentId } from "@noli/contracts";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@noli/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { connectionAtomRuntime } from "../runtime";
import { MeshFollowerService, type PendingMachine } from "./follower";
import { readUnsentCounts, unsentSummary } from "./unsent";

/**
 * The user's Forget, enable switch and Retry for a paired machine. The registry neither removes a
 * platform registration nor saves its switch, and a retry needs a fresh grant first, so the follower
 * owns all three (section 5.2 of PORT-PLAN.md). One at a time, like the catalog's own commands.
 */
const scheduler = createAtomCommandScheduler();

export const forgetMachine = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.forgetMachine",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.forgetMachine")(function* (environmentId: EnvironmentId) {
    return yield* (yield* MeshFollowerService).forget(environmentId);
  }),
});

export const setMachineEnabled = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.setMachineEnabled",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.setMachineEnabled")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly enabled: boolean;
  }) {
    return yield* (yield* MeshFollowerService).setEnabled(input.environmentId, input.enabled);
  }),
});

export const retryMachine = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.retryMachine",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.retryMachine")(function* (environmentId: EnvironmentId) {
    return yield* (yield* MeshFollowerService).retry(environmentId);
  }),
});

/** Forget for a paired machine that has no registration yet, by its instance. */
export const forgetPairedMachine = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.forgetPairedMachine",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.forgetPairedMachine")(function* (instanceId: string) {
    return yield* (yield* MeshFollowerService).forgetPaired(instanceId);
  }),
});

/** Retry for a paired machine that has no registration yet. */
export const retryPairedMachine = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.retryPairedMachine",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.retryPairedMachine")(function* (instanceId: string) {
    return yield* (yield* MeshFollowerService).retryMachine(instanceId);
  }),
});

/** The waiting machine takes over the environment, and its data, of the older record holding it. */
export const handOverMachine = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.handOverMachine",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.handOverMachine")(function* (instanceId: string) {
    return yield* (yield* MeshFollowerService).handOver(instanceId);
  }),
});

export const turnOffMesh = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.turnOff",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.turnOff")(function* () {
    return yield* (yield* MeshFollowerService).turnOff;
  }),
});

export const turnOnMesh = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.turnOn",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.turnOn")(function* () {
    return yield* (yield* MeshFollowerService).turnOn;
  }),
});

/** Stops every machine, resets this phone's Mesh identity, and forgets every machine's data. */
export const resetMeshIdentity = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.resetIdentity",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.resetIdentity")(function* () {
    return yield* (yield* MeshFollowerService).resetIdentity;
  }),
});

/** Forgets every machine's data, then clears the status `state_reset`. */
export const acknowledgeMeshStateReset = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.acknowledgeStateReset",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.acknowledgeStateReset")(function* () {
    return yield* (yield* MeshFollowerService).acknowledgeStateReset;
  }),
});

/** Opens the node, as the first foreground does; pending until storage is ready. */
export const startMesh = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.start",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-start" },
  execute: Effect.fn("mesh.start")(function* () {
    return yield* (yield* MeshFollowerService).start;
  }),
});

const EMPTY_PENDING: ReadonlyMap<string, PendingMachine> = new Map();

const pendingMachinesResultAtom = connectionAtomRuntime.atom(
  Stream.unwrap(
    MeshFollowerService.pipe(Effect.map((follower) => SubscriptionRef.changes(follower.pending))),
  ),
  { initialValue: EMPTY_PENDING },
);

/** Paired machines with no registration yet: they denied this phone, or wait for an environment. */
export const pendingMachinesAtom = Atom.make((get) =>
  AsyncResult.getOrElse(get(pendingMachinesResultAtom), () => EMPTY_PENDING),
).pipe(Atom.withLabel("mesh-pending-machines"));

/** Asks before Forget, saying first how many unsent drafts and outbox items it deletes. */
export async function confirmForgetMachine(
  machine: { readonly environmentId: EnvironmentId; readonly label: string },
  forget: () => void,
): Promise<void> {
  const counts = await readUnsentCounts([machine.environmentId]);
  const name = machine.label;
  Dialog.alert(
    m(msg`Forget ${{ name }}?`),
    [
      unsentSummary(counts),
      m(
        msg`This phone stops trusting ${{ name }} and deletes its cached threads here. It does not revoke this phone on ${{ name }}: revoke it there to end its access. Switch it off instead to keep it saved.`,
      ),
    ].join("\n\n"),
    [
      { text: m(msg("Cancel")), style: "cancel" },
      { text: m(msg("Forget")), style: "destructive", onPress: forget },
    ],
  );
}
