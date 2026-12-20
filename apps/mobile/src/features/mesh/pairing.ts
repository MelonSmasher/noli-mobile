import type { MeshPeer, NodeStatus, Pairing } from "../../../modules/noli-mesh";
import type { NodeStage } from "./stage";

/**
 * What the phone shows for each outgoing pairing in Mesh Core's status. Only `complete` grants
 * anything. The machine's owner rejecting it ends in `error`, so it shows as a failure;
 * `rejected` is this phone's own cancel.
 */
export type PairingOutcome =
  | { readonly kind: "active"; readonly pairing: Pairing }
  | { readonly kind: "paired"; readonly pairing: Pairing }
  | { readonly kind: "expired"; readonly pairing: Pairing }
  | { readonly kind: "failed"; readonly pairing: Pairing; readonly reason: string | null }
  | { readonly kind: "cancelled"; readonly pairing: Pairing };

const isActive = (pairing: Pairing) => pairing.state === "pending" || pairing.state === "approved";

/**
 * One entry per machine: its active pairing if it has one, otherwise its newest ended one, unless
 * the user dismissed that one.
 */
export function pairingOutcomes(
  pairings: readonly Pairing[],
  dismissed: ReadonlySet<string>,
): PairingOutcome[] {
  const byPeer = new Map<string, Pairing>();
  for (const pairing of pairings) {
    if (pairing.direction !== "outgoing") continue;
    const current = byPeer.get(pairing.peer_id);
    if (
      current === undefined ||
      (isActive(pairing) && !isActive(current)) ||
      (isActive(pairing) === isActive(current) && pairing.expires_ms > current.expires_ms)
    ) {
      byPeer.set(pairing.peer_id, pairing);
    }
  }
  const outcomes: PairingOutcome[] = [];
  for (const pairing of byPeer.values()) {
    if (isActive(pairing)) {
      outcomes.push({ kind: "active", pairing });
      continue;
    }
    if (dismissed.has(pairing.request_id)) continue;
    switch (pairing.state) {
      case "complete":
        outcomes.push({ kind: "paired", pairing });
        break;
      case "expired":
        outcomes.push({ kind: "expired", pairing });
        break;
      case "rejected":
        outcomes.push({ kind: "cancelled", pairing });
        break;
      case "error":
        outcomes.push({ kind: "failed", pairing, reason: pairing.error });
        break;
    }
  }
  return outcomes;
}

/** `m:ss` left in the comparison window, or null once it has passed. */
export function countdown(expiresMs: number, now: number): string | null {
  const left = Math.ceil((expiresMs - now) / 1000);
  if (left <= 0) return null;
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** The request id in the pairing JSON `pairStart` resolves with, or null if it has none. */
export function requestIdOf(json: string): string | null {
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === "object" &&
      parsed !== null &&
      "request_id" in parsed &&
      typeof parsed.request_id === "string"
      ? parsed.request_id
      : null;
  } catch {
    return null;
  }
}

/** A machine this phone is paired with, as the picker lists it. */
export interface PairedEntry {
  readonly instanceId: string;
  readonly name: string;
  readonly online: boolean | null;
}

/** A Noli machine discovery found that this phone is not paired with. */
export interface DiscoveredEntry {
  readonly instanceId: string;
  readonly peerId: string;
  readonly name: string;
  /** A paired machine with this name or tailnet device: this one answers with another key. */
  readonly matches: string | null;
  /** That paired machine answers now too, so this is another machine, not it after a reset. */
  readonly matchOnline: boolean;
}

export interface PickerList {
  readonly paired: readonly PairedEntry[];
  readonly discovered: readonly DiscoveredEntry[];
}

/**
 * The peer a Pair again pairs now: the machine it names, paired or not (its pin is replaced on
 * completion), once Mesh Core reports it online and no other command runs.
 */
export function pairAgainTarget(
  instanceId: string | undefined,
  status: NodeStatus,
  busy: boolean,
): string | null {
  if (instanceId === undefined || instanceId === "" || busy) return null;
  // A pinned machine is paired again only on the peer its pin names: another peer giving that
  // instance id is not it, so while the pinned one is offline it is waited for.
  const pinnedPeer = status.servers.find((server) => server.instance_id === instanceId)?.peer_id;
  if (pinnedPeer !== undefined && pinnedPeer !== "") {
    const pinned = status.peers.find((candidate) => candidate.peer_id === pinnedPeer);
    return pinned?.online === true ? pinnedPeer : null;
  }
  const named = status.peers.filter(
    (candidate) => candidate.instance_id === instanceId && candidate.peer_id !== "",
  );
  return (
    (
      named.find((candidate) => candidate.paired && candidate.online) ??
      named.find((candidate) => candidate.online)
    )?.peer_id ?? null
  );
}

/** Paired machines, then the Noli machines discovery found, each by name. Keyed by instance id. */
export function pickerList(status: NodeStatus): PickerList {
  const byName = (a: { readonly name: string }, b: { readonly name: string }) =>
    a.name.localeCompare(b.name);
  const pinned = new Set(status.servers.map((server) => server.instance_id));
  const paired = [...status.servers].sort(byName).map((server): PairedEntry => {
    const peer = status.peers.find((candidate) => candidate.instance_id === server.instance_id);
    return { instanceId: server.instance_id, name: server.name, online: peer?.online ?? null };
  });
  // Each candidate on its own: whether the paired key still answers proves nothing about it. The
  // same tailnet device is the stronger match, so it is looked for first.
  const matchOf = (peer: MeshPeer) =>
    (peer.peer_id === ""
      ? undefined
      : status.servers.find((server) => server.peer_id === peer.peer_id)) ??
    (peer.name === "" ? undefined : status.servers.find((server) => server.name === peer.name));
  const discovered = status.peers
    .filter(
      (peer) =>
        peer.online && !peer.paired && peer.instance_id !== "" && !pinned.has(peer.instance_id),
    )
    .sort(byName)
    .map((peer): DiscoveredEntry => {
      const match = matchOf(peer);
      return {
        instanceId: peer.instance_id,
        peerId: peer.peer_id,
        name: peer.name,
        matches: match?.name ?? null,
        matchOnline:
          match !== undefined &&
          status.peers.some((other) => other.instance_id === match.instance_id && other.online),
      };
    });
  return { paired, discovered };
}

/**
 * Whether this phone's node is far enough along to pick a machine: online. Until then the pairing
 * flow shows the node, and a frame around it can keep the node's own step on screen.
 */
export function nodeReady(view: { readonly stage: NodeStage }): boolean {
  return view.stage.kind === "online";
}

/**
 * Where the pairing flow is. Until the node is online it shows the node's stage; then the machine
 * list, or one pairing from comparison to its end. Only pairings this flow started (`started`) show
 * how they ended, and once the one it confirmed completes, the flow is done.
 */
export type PairingStep =
  | { readonly step: "node" }
  | { readonly step: "pick" }
  | { readonly step: "compare"; readonly pairing: Pairing }
  | { readonly step: "ended"; readonly outcome: PairingOutcome }
  | { readonly step: "done"; readonly pairing: Pairing };

export function pairingStep(input: {
  readonly stage: NodeStage;
  readonly outcomes: readonly PairingOutcome[];
  readonly started: ReadonlySet<string>;
  readonly confirmed: string | null;
}): PairingStep {
  const confirmed = input.outcomes.find(
    (outcome) => outcome.pairing.request_id === input.confirmed,
  );
  if (confirmed?.kind === "paired") return { step: "done", pairing: confirmed.pairing };
  // A pairing under way stays on screen whatever the node does meanwhile.
  const active = input.outcomes.find((outcome) => outcome.kind === "active");
  if (active !== undefined) return { step: "compare", pairing: active.pairing };
  if (!nodeReady(input)) return { step: "node" };
  const ended = input.outcomes.find((outcome) => input.started.has(outcome.pairing.request_id));
  if (ended !== undefined) return { step: "ended", outcome: ended };
  return { step: "pick" };
}

/**
 * The pairing on screen that no flow owns, if one is still waiting for the machine: left from
 * before a JavaScript reload, say. The flow takes it as its own, so leaving cancels it. One the
 * machine approved is never taken: the user may have confirmed it on an earlier screen. `owned` is
 * every flow's ([PairingOwners.all]): another flow's pairing is never taken over.
 */
export function leftoverOf(step: PairingStep, owned: ReadonlySet<string>): string | null {
  if (step.step !== "compare" || step.pairing.state !== "pending") return null;
  if (owned.has(step.pairing.request_id)) return null;
  return step.pairing.request_id;
}

/**
 * Which pairing flow owns each pairing, shared by every flow mounted at once (the first-run frame
 * and the sheet, should both ever show), so one never takes another's pairing as left over, nor
 * cancels it when it goes. Read in render through [version] and [subscribe].
 */
export interface PairingOwners {
  readonly all: () => ReadonlySet<string>;
  readonly ownedBy: (owner: object) => ReadonlySet<string>;
  /** Owns [requestId] if no other flow does; says whether [owner] owns it now. */
  readonly claim: (requestId: string, owner: object) => boolean;
  /** Lets go of [requestId] if [owner] owns it. */
  readonly release: (requestId: string, owner: object) => void;
  /**
   * [owner] cancelled [requestId]: no flow owns it, and none takes it as left over while the
   * cancel is on its way (status may still show it waiting).
   */
  readonly retire: (requestId: string, owner: object) => void;
  readonly version: () => number;
  readonly subscribe: (listener: () => void) => () => void;
}

/** A pairing's window (`noli_mesh_pair_start`) and a little: a cancelled one is gone by then. */
const RETIRED_FOR_MS = 130_000;

export function pairingOwners(): PairingOwners {
  const owners = new Map<string, object>();
  const listeners = new Set<() => void>();
  const retired = {};
  let version = 0;
  const changed = () => {
    version += 1;
    for (const listener of Array.from(listeners)) listener();
  };
  return {
    all: () => new Set(owners.keys()),
    ownedBy: (owner) =>
      new Set([...owners].filter(([, held]) => held === owner).map(([requestId]) => requestId)),
    claim: (requestId, owner) => {
      const held = owners.get(requestId);
      if (held !== undefined) return held === owner;
      owners.set(requestId, owner);
      changed();
      return true;
    },
    release: (requestId, owner) => {
      if (owners.get(requestId) !== owner) return;
      owners.delete(requestId);
      changed();
    },
    retire: (requestId, owner) => {
      if (owners.get(requestId) !== owner) return;
      owners.set(requestId, retired);
      changed();
      // Kept only while status may still show it: past its window, it is gone either way.
      setTimeout(() => {
        if (owners.get(requestId) !== retired) return;
        owners.delete(requestId);
        changed();
      }, RETIRED_FOR_MS);
    },
    version: () => version,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Every pairing flow's, for this JavaScript runtime. */
export const sharedPairingOwners = pairingOwners();

/**
 * The step the pairing flow reports to a frame around it: section 7's steps, with comparing split
 * by the machine's answer. `approve` waits for the machine to approve this phone (the pairing is
 * `pending`); `confirm` waits for the user to compare the emoji and confirm (it is `approved`),
 * and stays until Mesh Core reports the pairing complete.
 */
export type PairingFlowStep = "node" | "pick" | "approve" | "confirm" | "ended" | "done";

export function flowStepOf(step: PairingStep): PairingFlowStep {
  if (step.step !== "compare") return step.step;
  return step.pairing.state === "approved" ? "confirm" : "approve";
}

/**
 * The pairings one pairing flow started, and which of them leaving it cancels. A pairing left open
 * would hold its machine's approval prompt until it expires, however the flow was left (close,
 * back, swipe), so leaving cancels each one except the one whose confirm is out.
 */
export interface PairingOwnership {
  /**
   * Keeps a pairing this flow started, and says whether it was kept. One that started after the
   * flow went is cancelled at once: nobody is left to compare it. One another flow owns already
   * (two flows took the same leftover) is not kept, and not cancelled.
   */
  readonly started: (requestId: string) => boolean;
  /**
   * Marked before the confirm is sent (`sent`): leaving while it is out must not cancel it. A
   * confirm that failed is unmarked, and cancelled if the flow has gone meanwhile.
   */
  readonly confirming: (requestId: string, sent: boolean) => void;
  /** The flow went: cancels its unfinished pairings. */
  readonly leave: () => void;
  /**
   * The flow is shown again after it went (its effects ran again): pairings it starts from now on
   * are its own. Those it cancelled stay cancelled.
   */
  readonly enter: () => void;
  /** The pairings this flow owns now: those it started or took over, until it went. */
  readonly owned: () => ReadonlySet<string>;
}

export function pairingOwnership(
  cancel: (requestId: string) => void,
  owners: PairingOwners = sharedPairingOwners,
): PairingOwnership {
  const self = {};
  const requests = new Set<string>();
  let confirmed: string | null = null;
  let gone = false;
  return {
    started: (requestId) => {
      if (gone) {
        // Started after the flow went: cancelled, unless another flow took it meanwhile.
        if (owners.claim(requestId, self)) {
          owners.retire(requestId, self);
          cancel(requestId);
        }
        return false;
      }
      if (!owners.claim(requestId, self)) return false;
      requests.add(requestId);
      return true;
    },
    confirming: (requestId, sent) => {
      if (sent) {
        confirmed = requestId;
        return;
      }
      if (confirmed === requestId) confirmed = null;
      if (gone) {
        requests.delete(requestId);
        cancel(requestId);
      }
    },
    leave: () => {
      gone = true;
      for (const requestId of requests) {
        // The one whose confirm is out is let go of, not cancelled (it is approved, so no flow
        // takes it as left over), and kept for its confirm's failure; the rest are cancelled.
        if (requestId === confirmed) {
          owners.release(requestId, self);
          continue;
        }
        owners.retire(requestId, self);
        requests.delete(requestId);
        cancel(requestId);
      }
    },
    enter: () => {
      gone = false;
    },
    owned: () => owners.ownedBy(self),
  };
}
