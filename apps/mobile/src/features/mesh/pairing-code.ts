import { decodeMeshPairingHint, type MeshPairingHintProblem } from "@noli/contracts";
import { msg } from "gt-react-native";

import type { NodeStatus } from "../../../modules/noli-mesh";
import { m, type MessageResolver } from "../../i18n/messages";

/**
 * A scanned pairing code (section 9.4 of .noli-port/PORT-PLAN.md): the machine it names, by
 * instance id, or why it was refused. It never pairs: the phone still compares the emoji and the
 * machine still approves.
 */
export type PairingCode =
  | { readonly kind: "hint"; readonly instanceId: string; readonly expiresMs: number }
  | { readonly kind: "refused"; readonly problem: MeshPairingHintProblem };

export function readPairingCode(text: string, nowMs: number): PairingCode {
  const decoded = decodeMeshPairingHint(text, nowMs);
  return decoded.ok
    ? { kind: "hint", instanceId: decoded.hint.instanceId, expiresMs: decoded.hint.expiresMs }
    : { kind: "refused", problem: decoded.problem };
}

/**
 * What a code names among the machines this phone's discovery found: only the peer whose instance
 * id matches exactly, never one by its name. Mesh Core checks that id against the peer's key.
 */
export type CodeMatch =
  | { readonly kind: "found"; readonly peerId: string; readonly name: string }
  | { readonly kind: "paired"; readonly name: string }
  | { readonly kind: "looking" }
  | { readonly kind: "notFound" };

export function matchPairingCode(
  instanceId: string,
  status: NodeStatus,
  discovering: boolean,
): CodeMatch {
  const paired = status.servers.find((server) => server.instance_id === instanceId);
  if (paired !== undefined) return { kind: "paired", name: paired.name };
  // Discovery can report the pairing before the paired servers list does.
  const pairedPeer = status.peers.find(
    (candidate) => candidate.instance_id === instanceId && candidate.paired,
  );
  if (pairedPeer !== undefined) return { kind: "paired", name: pairedPeer.name };
  const peer = status.peers.find(
    (candidate) => candidate.instance_id === instanceId && candidate.online && !candidate.paired,
  );
  if (peer !== undefined) return { kind: "found", peerId: peer.peer_id, name: peer.name };
  return discovering ? { kind: "looking" } : { kind: "notFound" };
}

/**
 * The peer a scan pairs now: the one its code named, once no other command runs. A discovery
 * still under way would refuse the pairing as busy, so it waits for that to settle.
 */
export function scanPairTarget(match: CodeMatch | null, busy: boolean): string | null {
  return match?.kind === "found" && !busy ? match.peerId : null;
}

/** Why a scanned code was refused, as the user reads it. */
export function refusalCopy(problem: MeshPairingHintProblem, resolve: MessageResolver = m): string {
  switch (problem) {
    case "oversized":
    case "not_noli":
    case "malformed":
      return resolve(
        msg(
          "That isn't a Noli pairing code. On the machine, open Settings › Environments › Noli Mesh and show the code under Pair a phone.",
        ),
      );
    case "outdated":
      return resolve(
        msg(
          "That code is from Noli 0.1, which this app can't pair with. Update Noli on the machine.",
        ),
      );
    case "unknown_version":
      return resolve(msg("That code is from a newer Noli. Update this app, then scan it again."));
    case "expired":
      return resolve(
        msg(
          "That code has expired. Show a new one on the machine and scan that. If a new one is refused too, check that the date and time on this device and on the machine are set automatically.",
        ),
      );
    case "future":
      return resolve(
        msg(
          "That code isn't valid yet. Check that the date and time on this device and on the machine are set automatically, then scan again.",
        ),
      );
  }
}
