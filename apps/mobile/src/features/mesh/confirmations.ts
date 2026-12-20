import type { EnvironmentId } from "@noli/contracts";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { readUnsentCounts, unsentSummary } from "../../connection/mesh/unsent";
import { m } from "../../i18n/messages";

const ask = (
  title: string,
  message: string,
  confirm: string,
  onConfirm: () => void,
  destructive = true,
) =>
  Dialog.alert(title, message, [
    { text: m(msg("Cancel")), style: "cancel" },
    { text: confirm, style: destructive ? "destructive" : "default", onPress: onConfirm },
  ]);

/** Reset deletes every Mesh machine's data here: the count comes first. */
export async function confirmResetIdentity(
  environmentIds: readonly EnvironmentId[],
  onConfirm: () => void,
): Promise<void> {
  const counts = await readUnsentCounts(environmentIds);
  ask(
    m(msg("Reset this device's identity?")),
    [
      unsentSummary(counts),
      m(
        msg(
          "This device gets a new Noli Mesh identity. Its keys, every pairing, its Tailscale sign-in, and every machine's cached threads here are deleted. Threads on your machines are not touched. Each machine keeps this device's old grant until you revoke it there.",
        ),
      ),
    ].join("\n\n"),
    m(msg("Reset")),
    onConfirm,
  );
}

/** Acknowledging a new identity lets every machine's data here go: the count comes first. */
export async function confirmStateResetAcknowledged(
  environmentIds: readonly EnvironmentId[],
  onConfirm: () => void,
): Promise<void> {
  const counts = await readUnsentCounts(environmentIds);
  ask(
    m(msg("Start over with the new identity?")),
    [
      unsentSummary(counts),
      m(
        msg(
          "Pair your machines again first: each one you pair again keeps its threads, drafts and outbox here. One that comes back under a new identity keeps them only once you use the older record's data for it. The rest are forgotten, with what this device keeps of them.",
        ),
      ),
    ].join("\n\n"),
    m(msg("Continue")),
    onConfirm,
  );
}

/** A machine's earlier environment goes with its cached data: the count comes first. */
export async function confirmRetiredAcknowledged(
  retired: { readonly environmentId: EnvironmentId; readonly machineName: string },
  onConfirm: () => void,
): Promise<void> {
  const counts = await readUnsentCounts([retired.environmentId]);
  const machine = retired.machineName;
  ask(
    m(msg`Delete what this device kept from before ${{ machine }} was reset?`),
    [
      unsentSummary(counts),
      m(
        msg`The threads this device cached from ${{ machine }}'s earlier environment are deleted here. ${{ machine }} itself is not touched.`,
      ),
    ].join("\n\n"),
    m(msg("Delete")),
    onConfirm,
  );
}

/** A paired machine with no registration has no data here; Forget only unpairs it. */
export function confirmForgetUnregistered(machine: string, onConfirm: () => void): void {
  ask(
    m(msg`Forget ${{ machine }}?`),
    m(
      msg`This device stops trusting ${{ machine }}. Nothing is cached here for it, so nothing else is deleted. It does not revoke this device on ${{ machine }}: revoke it there to end its access.`,
    ),
    m(msg("Forget")),
    onConfirm,
  );
}

/**
 * The waiting machine inherits the older record's cached threads, drafts and outbox, and this phone
 * stops trusting the older record's pairing: both are said before.
 */
export function confirmHandOver(machine: string, holder: string, onConfirm: () => void): void {
  ask(
    m(msg("Use the older record's data?")),
    m(
      msg`${{ machine }} takes over the cached threads, drafts and outbox this device keeps for ${{ holder }}, and this device forgets any pairing it still has with ${{ holder }}. ${{ holder }} keeps this device's grant until you revoke it there. Do this only if it is the same machine, reset or reinstalled.`,
    ),
    m(msg("Use its data and forget the old pairing")),
    onConfirm,
    false,
  );
}

/** Discarding unreadable state gives this phone a new identity. */
export function confirmDiscardState(onConfirm: () => void): void {
  ask(
    m(msg("Discard the saved state?")),
    m(
      msg(
        "Noli Mesh deletes this device's unreadable state and its keys, then starts with a new identity. You sign in and pair your machines again; each keeps this device's old grant until you revoke it there.",
      ),
    ),
    m(msg("Discard")),
    onConfirm,
  );
}
