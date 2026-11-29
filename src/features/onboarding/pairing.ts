import type { Pairing } from "@melonsmasher/noli-contracts";

/**
 * What the phone shows for each outgoing pairing in Mesh Core's status
 * (`mesh/pairing.go`). A transaction ends in one of:
 * - `complete`: paired; the machine joins the paired list.
 * - `expired`: the 120 s comparison window passed.
 * - `error`: the connection or saving the pairing failed (`error` says why).
 *   The server's owner rejecting it also ends here ("pairing closed before
 *   completion"), so it is shown as a failure too.
 * - `rejected`: this phone cancelled it (`noli_mesh_pair_cancel` is the
 *   controller's reject); not a failure.
 * No ended state grants anything except `complete`.
 */
export type PairingOutcome =
  | { readonly kind: "active"; readonly pairing: Pairing }
  | { readonly kind: "paired"; readonly pairing: Pairing }
  | { readonly kind: "expired"; readonly pairing: Pairing }
  | { readonly kind: "failed"; readonly pairing: Pairing; readonly reason: string }
  | { readonly kind: "cancelled"; readonly pairing: Pairing };

/**
 * One entry per peer: its active pairing if it has one, otherwise its most
 * recent ended one (by expiry), unless the user dismissed that one.
 */
export function pairingOutcomes(
  pairings: readonly Pairing[],
  dismissed: ReadonlySet<string>,
): PairingOutcome[] {
  const byPeer = new Map<string, Pairing>();
  for (const pairing of pairings) {
    if (pairing.direction !== "outgoing") continue;
    const current = byPeer.get(pairing.peer_id);
    const active = (p: Pairing) => p.state === "pending" || p.state === "approved";
    if (
      current === undefined ||
      (active(pairing) && !active(current)) ||
      (active(pairing) === active(current) && pairing.expires_ms > current.expires_ms)
    ) {
      byPeer.set(pairing.peer_id, pairing);
    }
  }
  const outcomes: PairingOutcome[] = [];
  for (const pairing of byPeer.values()) {
    if (pairing.state === "pending" || pairing.state === "approved") {
      outcomes.push({ kind: "active", pairing });
      continue;
    }
    if (dismissed.has(pairing.request_id)) continue;
    if (pairing.state === "complete") outcomes.push({ kind: "paired", pairing });
    else if (pairing.state === "expired") outcomes.push({ kind: "expired", pairing });
    else if (pairing.state === "rejected") outcomes.push({ kind: "cancelled", pairing });
    else if (pairing.state === "error") {
      outcomes.push({ kind: "failed", pairing, reason: pairing.error ?? "Pairing failed." });
    }
  }
  return outcomes;
}
