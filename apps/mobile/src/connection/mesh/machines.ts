import type { EnvironmentId } from "@noli/contracts";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@noli/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { connectionAtomRuntime } from "../runtime";
import { MeshFollowerService } from "./follower";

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

/** Asks before Forget. The follower's version first says how many unsent items Forget deletes. */
export function confirmForgetMachine(
  machine: { readonly environmentId: EnvironmentId; readonly label: string },
  forget: () => void,
): void {
  const label = machine.label;
  Dialog.alert(
    m(msg("Remove from this device?")),
    m(
      msg`Forget ${{ name: label }} and its cached threads on this device. Switch it off instead to keep it saved.`,
    ),
    [
      { text: m(msg("Cancel")), style: "cancel" },
      { text: m(msg("Remove")), style: "destructive", onPress: forget },
    ],
  );
}
