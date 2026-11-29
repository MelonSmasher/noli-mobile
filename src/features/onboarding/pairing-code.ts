import {
  decodePairingHint,
  type PairingHint,
  type PairingHintProblem,
} from "@melonsmasher/noli-contracts";

import type { DiscoveredMachine, MachineList } from "./machines";

/**
 * A scanned or pasted pairing code. The code a Noli
 * desktop or `noli-server mesh hint` shows names one server by its key
 * fingerprint, so this phone can preselect it among the machines its own
 * discovery found. It never pairs: the user still taps Pair, both devices
 * compare the emoji, the machine approves and this phone confirms.
 */
export type PairingCode =
  | { readonly kind: "hint"; readonly hint: PairingHint }
  | { readonly kind: "refused"; readonly title: string; readonly detail: string };

const NOT_A_PAIRING_CODE = {
  title: "That isn't a Noli pairing code",
  detail:
    "Scan the code under Pair a phone in Noli → Settings → Noli Mesh on the machine, or the one noli-server mesh hint prints.",
};

const REFUSALS: Readonly<Record<PairingHintProblem, { title: string; detail: string }>> = {
  oversized: NOT_A_PAIRING_CODE,
  not_noli: NOT_A_PAIRING_CODE,
  malformed: NOT_A_PAIRING_CODE,
  unknown_version: {
    title: "This pairing code is from a newer Noli",
    detail: "Update Noli Mobile, then scan it again. You can also pick the machine from the list.",
  },
  expired: {
    title: "This pairing code has expired",
    detail: "Codes last 10 minutes. Show a new one on the machine and scan that.",
  },
  future: {
    title: "This pairing code isn't valid yet",
    detail:
      "It expires later than any Noli code can. Check that this phone's date and time are set automatically, then scan again.",
  },
};

/**
 * Reads `text` with the contracts decoder at `nowMs` (default: now), strictly:
 * anything it refuses says why, plainly.
 */
export function readPairingCode(text: string, nowMs: number = Date.now()): PairingCode {
  const decoded = decodePairingHint(text, nowMs);
  if (decoded.ok) return { kind: "hint", hint: decoded.hint };
  return { kind: "refused", ...REFUSALS[decoded.problem] };
}

/** What a decoded hint names among the machines this phone found. */
export type HintMatch =
  /** Discovered, with the key the code names: preselected, never paired. */
  | { readonly kind: "selected"; readonly machine: DiscoveredMachine }
  /** Already paired with this phone. */
  | { readonly kind: "paired"; readonly name: string }
  /** Not found yet; a discovery is running. */
  | { readonly kind: "looking"; readonly name: string }
  /** A machine with the code's name answers with a different key. */
  | { readonly kind: "mismatch"; readonly name: string }
  /** No machine with the code's key answered discovery. */
  | { readonly kind: "notFound"; readonly name: string };

/**
 * Matches by key fingerprint only. A name is a label: a machine that shows
 * the code's name but a different key is never selected.
 */
export function matchPairingHint(
  hint: PairingHint,
  list: MachineList,
  looking: boolean,
): HintMatch {
  const machine = list.discovered.find((m) => m.instanceId === hint.instance_id);
  if (machine) return { kind: "selected", machine };
  const paired = list.paired.find((m) => m.instanceId === hint.instance_id);
  if (paired) return { kind: "paired", name: paired.name };
  if (looking) return { kind: "looking", name: hint.name };
  const sameName = [...list.discovered, ...list.paired].some((m) => m.name === hint.name);
  return { kind: sameName ? "mismatch" : "notFound", name: hint.name };
}

/** The notice for a match, or null when the selected row speaks for itself. */
export function hintNotice(match: HintMatch): {
  readonly tone: "info" | "warn" | "bad";
  readonly title: string;
  readonly detail: string;
} | null {
  switch (match.kind) {
    case "selected":
      return null;
    case "paired":
      return {
        tone: "info",
        title: `This phone is already paired with ${match.name}`,
        detail: "Nothing to do. To pair again, forget it first.",
      };
    case "looking":
      return {
        tone: "info",
        title: `Looking for ${match.name}…`,
        detail: "Checking your tailnet for the machine this code names.",
      };
    case "mismatch":
      return {
        tone: "bad",
        title: `This code doesn't match the ${match.name} on your mesh`,
        detail: `A machine named ${match.name} answers here with a different key than the code names, so it wasn't selected. Show a new code on ${match.name}; if it still doesn't match, don't pair it.`,
      };
    case "notFound":
      return {
        tone: "bad",
        title: `${match.name} wasn't found on your mesh`,
        detail: `Nothing was paired. Start Noli or noli-server on ${match.name}, connect it to Tailscale, then look for machines again.`,
      };
  }
}
