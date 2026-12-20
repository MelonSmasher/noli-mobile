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
import { type MeshBinding, MeshFollowerService, type PendingMachine } from "./follower";
import type { RetiredBinding, StoredMachine } from "./machines-document";
import { liveServerUpdate } from "./native-live";
import {
  askServerUpdate,
  followServerUpdate,
  requestServerUpdate,
  type ServerUpdateView,
} from "./server-update";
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
  // A registered row names its machine, so a Forget never reaches another one's environment.
  execute: Effect.fn("mesh.forgetMachine")(function* (target: EnvironmentId | MeshBinding) {
    const follower = yield* MeshFollowerService;
    return typeof target === "string"
      ? yield* follower.forget(target)
      : yield* follower.forget(target.environmentId, target.instanceId);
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

/** Acknowledges a machine's earlier environment: that retired binding and its data go, nothing else. */
export const forgetRetiredEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.forgetRetired",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.forgetRetired")(function* (binding: MeshBinding) {
    return yield* (yield* MeshFollowerService).forgetRetired(binding);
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

/** Retry for a paired machine by its instance, registered or not. */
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
  execute: Effect.fn("mesh.handOverMachine")(function* (claim: {
    readonly instanceId: string;
    readonly holderInstanceId: string;
    readonly environmentId: EnvironmentId;
  }) {
    return yield* (yield* MeshFollowerService).handOver(claim);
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

/** The bindings a reset of this phone's identity deletes, to count before asking. */
export const meshResetTargets = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.resetTargets",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.resetTargets")(function* () {
    return yield* (yield* MeshFollowerService).resetTargets;
  }),
});

/**
 * Stops every machine, resets this phone's Mesh identity, and forgets every machine's data.
 * `expected`: the environments the user was told it deletes; more fails, with nothing done.
 */
export const resetMeshIdentity = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.resetIdentity",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.resetIdentity")(function* (expected: ReadonlyArray<MeshBinding>) {
    return yield* (yield* MeshFollowerService).resetIdentity(expected);
  }),
});

/** The bindings acknowledging a state reset deletes: machines Mesh Core no longer pairs. */
export const meshStateResetTargets = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.stateResetTargets",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.stateResetTargets")(function* () {
    return yield* (yield* MeshFollowerService).stateResetTargets;
  }),
});

/** Forgets the machines the reset dropped, then clears the status `state_reset`. */
export const acknowledgeMeshStateReset = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.acknowledgeStateReset",
  scheduler,
  concurrency: { mode: "serial", key: () => "mesh-machines" },
  execute: Effect.fn("mesh.acknowledgeStateReset")(function* (
    expected: ReadonlyArray<MeshBinding>,
  ) {
    return yield* (yield* MeshFollowerService).acknowledgeStateReset(expected);
  }),
});

/**
 * Confirms a pairing the user compared, through the follower: never while a state-reset
 * acknowledgement deletes, which waits for one in flight.
 */
export const confirmMeshPairing = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.confirmPairing",
  execute: Effect.fn("mesh.confirmPairing")(function* (requestId: string) {
    return yield* (yield* MeshFollowerService).confirmPairing(requestId);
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

/** The running status a started update answered with, by instance, for its follower to start from. */
const startedUpdates = new Map<string, ServerUpdateView>();

/**
 * Asks a paired server that runs an older Noli to update itself. Its status is read again after,
 * through `serverUpdateAtom`, which follows the update while it runs.
 */
export const requestMachineUpdate = createRuntimeCommand(connectionAtomRuntime, {
  label: "mesh.requestMachineUpdate",
  concurrency: { mode: "singleFlight", key: (instanceId: string) => instanceId },
  execute: Effect.fn("mesh.requestMachineUpdate")(function* (instanceId: string) {
    const started = yield* requestServerUpdate(() => liveServerUpdate.request(instanceId));
    startedUpdates.set(instanceId, started);
  }),
});

// Atom.family needs a primitive key; environment and instance ids and versions hold no NUL.
const KEY_DELIMITER = "\u0000";

const serverUpdateFamily = Atom.family((key: string) => {
  const [environmentId = "", instanceId = "", refusedVersion = ""] = key.split(KEY_DELIMITER);
  const follow = Effect.sync(() => {
    const started = startedUpdates.get(instanceId);
    startedUpdates.delete(instanceId);
    return followServerUpdate(
      askServerUpdate(() => liveServerUpdate.status(instanceId)),
      // A fresh session lifts the version skew it settled. Apart from this atom, which the row
      // going away interrupts: a retry cut short would leave the machine with no loop.
      MeshFollowerService.pipe(
        Effect.flatMap((follower) =>
          Effect.forkDetach(follower.retry(environmentId as EnvironmentId)),
        ),
        Effect.asVoid,
      ),
      { ...(started === undefined ? {} : { started }), refusedVersion },
    );
  });
  return connectionAtomRuntime
    .atom(Stream.unwrap(follow))
    .pipe(Atom.withLabel(`mesh-server-update:${instanceId}`));
});

/**
 * A paired server's update, asked while something shows it and followed while it runs.
 * `refusedVersion`: the version its session refused, so an update made meanwhile is noticed.
 */
export const serverUpdateAtom = (
  environmentId: EnvironmentId,
  instanceId: string,
  refusedVersion: string,
) => serverUpdateFamily([environmentId, instanceId, refusedVersion].join(KEY_DELIMITER));

const EMPTY_PENDING: ReadonlyMap<string, PendingMachine> = new Map();

// The follower's published state below is kept once read, as the catalog is: a list that mounts
// again must not show empty (a stored machine as "Setting up") until the stream delivers.

const pendingMachinesResultAtom = connectionAtomRuntime
  .atom(
    Stream.unwrap(
      MeshFollowerService.pipe(Effect.map((follower) => SubscriptionRef.changes(follower.pending))),
    ),
    { initialValue: EMPTY_PENDING },
  )
  .pipe(Atom.keepAlive);

/** Paired machines with no registration yet: they denied this phone, or wait for an environment. */
export const pendingMachinesAtom = Atom.make((get) =>
  AsyncResult.getOrElse(get(pendingMachinesResultAtom), () => EMPTY_PENDING),
).pipe(Atom.withLabel("mesh-pending-machines"));

const NONE_STORED: ReadonlyArray<StoredMachine> = [];

const storedMachinesResultAtom = connectionAtomRuntime
  .atom(
    Stream.unwrap(
      MeshFollowerService.pipe(Effect.map((follower) => SubscriptionRef.changes(follower.stored))),
    ),
    { initialValue: NONE_STORED },
  )
  .pipe(Atom.keepAlive);

/** The machines this phone keeps a registration for, installed in the registry or not yet. */
export const storedMachinesAtom = Atom.make((get) =>
  AsyncResult.getOrElse(get(storedMachinesResultAtom), () => NONE_STORED),
).pipe(Atom.withLabel("mesh-stored-machines"));

const NONE_DENIED: ReadonlySet<string> = new Set();

const deniedMachinesResultAtom = connectionAtomRuntime
  .atom(
    Stream.unwrap(
      MeshFollowerService.pipe(Effect.map((follower) => SubscriptionRef.changes(follower.denied))),
    ),
    { initialValue: NONE_DENIED },
  )
  .pipe(Atom.keepAlive);

/** Machines that refused this phone, by instance id: Settings offers to pair each again. */
export const deniedMachinesAtom = Atom.make((get) =>
  AsyncResult.getOrElse(get(deniedMachinesResultAtom), () => NONE_DENIED),
).pipe(Atom.withLabel("mesh-denied-machines"));

const NOT_FORGETTING: ReadonlyArray<RetiredBinding> = [];

const forgettingBindingsResultAtom = connectionAtomRuntime
  .atom(
    Stream.unwrap(
      MeshFollowerService.pipe(
        Effect.map((follower) => SubscriptionRef.changes(follower.forgetting)),
      ),
    ),
    { initialValue: NOT_FORGETTING },
  )
  .pipe(Atom.keepAlive);

/** Bindings whose removal (a Forget, Reset or acknowledgement) has not finished yet. */
export const forgettingBindingsAtom = Atom.make((get) =>
  AsyncResult.getOrElse(get(forgettingBindingsResultAtom), () => NOT_FORGETTING),
).pipe(Atom.withLabel("mesh-forgetting-bindings"));

/**
 * `MeshFollower.hasMachines` for the first-run frame's launch gate, read once while mounted: it
 * does not follow later pairings or Forgets. A failure means unknown, never "none".
 */
export const meshHasMachinesAtom = connectionAtomRuntime
  .atom(MeshFollowerService.pipe(Effect.flatMap((follower) => follower.hasMachines)))
  .pipe(Atom.withLabel("mesh-has-machines"));

/**
 * The paired machines Settings lists: those stored (not being forgotten) and those waiting for a
 * registration. One paired a moment ago, its environment not read yet, joins once it is.
 */
export const pairedMachineCountAtom = Atom.make((get) => {
  const stored = get(storedMachinesAtom).filter((machine) => machine.forgetting !== true);
  const known = new Set(stored.map((machine) => machine.instanceId));
  const waiting = [...get(pendingMachinesAtom).keys()].filter((id) => !known.has(id));
  return stored.length + waiting.length;
}).pipe(Atom.withLabel("mesh-paired-machine-count"));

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
        msg`This device stops trusting ${{ name }} and deletes its cached threads here. It does not revoke this device on ${{ name }}: revoke it there to end its access. Switch it off instead to keep it saved.`,
      ),
    ].join("\n\n"),
    [
      { text: m(msg("Cancel")), style: "cancel" },
      { text: m(msg("Forget")), style: "destructive", onPress: forget },
    ],
  );
}
