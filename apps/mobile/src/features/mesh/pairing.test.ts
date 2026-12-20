import { describe, expect, it, vi } from "vite-plus/test";

import type { MeshPeer, NodeStatus, Pairing } from "../../../modules/noli-mesh";
import {
  countdown,
  flowStepOf,
  leftoverOf,
  nodeReady,
  pairAgainTarget,
  pairingOutcomes,
  pairingOwners,
  pairingOwnership,
  pairingStep,
  pickerList,
  requestIdOf,
  type PairingOutcome,
} from "./pairing";
import type { NodeStage } from "./stage";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const NONE: ReadonlySet<string> = new Set();
const ONLINE: NodeStage = { kind: "online", warning: null };

const pairing = (overrides: Partial<Pairing>): Pairing => ({
  request_id: "1".repeat(64),
  peer_id: "peer-a",
  instance_id: A,
  name: "studio",
  direction: "outgoing",
  code: "0123-4567-89ab-cdef",
  state: "pending",
  expires_ms: 120_000,
  error: null,
  ...overrides,
});

const peer = (overrides: Partial<MeshPeer>): MeshPeer => ({
  peer_id: "peer-a",
  instance_id: A,
  name: "studio",
  online: true,
  paired: false,
  ...overrides,
});

const status = (overrides: Partial<NodeStatus>): NodeStatus => ({
  enabled: true,
  state: "online",
  auth_url: null,
  error: null,
  instance_id: "f".repeat(64),
  name: "phone",
  peers: [],
  servers: [],
  controllers: [],
  pairings: [],
  ...overrides,
});

const kinds = (outcomes: readonly PairingOutcome[]) => outcomes.map((outcome) => outcome.kind);

describe("pairing outcomes", () => {
  it("tells each ending apart: paired, expired, failed with its reason, cancelled here", () => {
    expect(kinds(pairingOutcomes([pairing({ state: "complete" })], NONE))).toEqual(["paired"]);
    expect(kinds(pairingOutcomes([pairing({ state: "expired" })], NONE))).toEqual(["expired"]);
    expect(kinds(pairingOutcomes([pairing({ state: "rejected" })], NONE))).toEqual(["cancelled"]);
    expect(
      pairingOutcomes(
        [pairing({ state: "error", error: "pairing closed before completion" })],
        NONE,
      ),
    ).toEqual([
      expect.objectContaining({ kind: "failed", reason: "pairing closed before completion" }),
    ]);
  });

  it("shows one per machine: the active pairing over an ended one, else the newest", () => {
    const old = pairing({ request_id: "a1", state: "expired", expires_ms: 1 });
    const retry = pairing({ request_id: "a2", state: "approved", expires_ms: 2 });
    const newer = pairing({ request_id: "a3", state: "error", expires_ms: 3 });
    expect(kinds(pairingOutcomes([old, retry], NONE))).toEqual(["active"]);
    expect(kinds(pairingOutcomes([old, newer], NONE))).toEqual(["failed"]);
  });

  it("drops a dismissed ending but never an active pairing", () => {
    const ended = pairing({ state: "expired" });
    expect(pairingOutcomes([ended], new Set([ended.request_id]))).toEqual([]);
    const active = pairing({ state: "approved" });
    expect(pairingOutcomes([active], new Set([active.request_id]))).toHaveLength(1);
  });
});

describe("the comparison window", () => {
  it("counts the 120 s down in m:ss and ends at zero", () => {
    expect(countdown(120_000, 0)).toBe("2:00");
    expect(countdown(120_000, 61_000)).toBe("0:59");
    expect(countdown(120_000, 119_001)).toBe("0:01");
    expect(countdown(120_000, 120_000)).toBeNull();
  });
});

describe("the request a pairing start returns", () => {
  it("reads the request id from the pairing, and nothing from anything else", () => {
    expect(requestIdOf(JSON.stringify(pairing({ request_id: "r1" })))).toBe("r1");
    expect(requestIdOf("not json")).toBeNull();
    expect(requestIdOf(JSON.stringify({ request_id: 7 }))).toBeNull();
  });
});

describe("the machine picker", () => {
  it("lists paired machines with their presence, then unpaired Noli machines found online", () => {
    const list = pickerList(
      status({
        servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
        peers: [
          peer({ paired: true }),
          peer({ peer_id: "peer-b", instance_id: B, name: "laptop" }),
          peer({ peer_id: "peer-c", instance_id: C, name: "away", online: false }),
          peer({ peer_id: "peer-d", instance_id: "", name: "not noli" }),
        ],
      }),
    );
    expect(list.paired).toEqual([{ instanceId: A, name: "studio", online: true }]);
    expect(list.discovered).toEqual([
      { instanceId: B, peerId: "peer-b", name: "laptop", matches: null, matchOnline: false },
    ]);
  });

  it("warns when a paired machine's name or device answers with a new key", () => {
    const list = pickerList(
      status({
        servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
        peers: [peer({ instance_id: B, paired: false })],
      }),
    );
    expect(list.paired).toEqual([{ instanceId: A, name: "studio", online: null }]);
    expect(list.discovered).toEqual([
      { instanceId: B, peerId: "peer-a", name: "studio", matches: "studio", matchOnline: false },
    ]);
  });

  it("warns about every other key under a paired machine's name, while its own key answers too", () => {
    const list = pickerList(
      status({
        servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
        peers: [
          peer({ paired: true }),
          peer({ peer_id: "peer-b", instance_id: B }),
          peer({ peer_id: "peer-c", instance_id: C }),
        ],
      }),
    );
    // The paired machine answers too, so each is another machine, not it after a reset.
    expect(
      list.discovered.map((machine) => [machine.instanceId, machine.matches, machine.matchOnline]),
    ).toEqual([
      [B, "studio", true],
      [C, "studio", true],
    ]);
  });
});

describe("pairing a machine again", () => {
  it("pairs the machine named, though it is paired, once it is online and nothing else runs", () => {
    const paired = status({
      servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
      peers: [peer({ paired: true }), peer({ peer_id: "peer-b", instance_id: B, name: "laptop" })],
    });
    expect(pairAgainTarget(A, paired, false)).toBe("peer-a");
    // Another command under way would refuse it as busy; it waits.
    expect(pairAgainTarget(A, paired, true)).toBeNull();
    // Offline, unknown, or no machine named: nothing yet.
    const away = status({ peers: [peer({ paired: true, online: false })] });
    expect(pairAgainTarget(A, away, false)).toBeNull();
    expect(pairAgainTarget(C, paired, false)).toBeNull();
    expect(pairAgainTarget(undefined, paired, false)).toBeNull();
  });

  it("prefers the pinned entry of that machine, and never a peer with no id", () => {
    const listed = status({
      peers: [
        peer({ peer_id: "peer-other", paired: false }),
        peer({ peer_id: "peer-a", paired: true }),
      ],
    });
    expect(pairAgainTarget(A, listed, false)).toBe("peer-a");
    // The pinned entry offline, another peer giving its id online: waited for, not passed over.
    const pinnedAway = status({
      servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
      peers: [
        peer({ peer_id: "peer-other", paired: false }),
        peer({ peer_id: "peer-a", paired: true, online: false }),
      ],
    });
    expect(pairAgainTarget(A, pinnedAway, false)).toBeNull();
    // Online on its pin's peer, it is that peer, whatever another one claims.
    const pinnedHere = status({
      servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
      peers: [peer({ peer_id: "peer-other" }), peer({ peer_id: "peer-a", paired: true })],
    });
    expect(pairAgainTarget(A, pinnedHere, false)).toBe("peer-a");
    expect(
      pairAgainTarget(A, status({ peers: [peer({ peer_id: "", paired: true })] }), false),
    ).toBeNull();
  });
});

describe("the machine picker's look-alikes", () => {
  it("matches no machine by an empty name or tailnet device", () => {
    const list = pickerList(
      status({
        servers: [{ instance_id: A, peer_id: "", name: "" }],
        peers: [peer({ peer_id: "", instance_id: B, name: "" })],
      }),
    );
    expect(list.discovered.map((machine) => machine.matches)).toEqual([null]);
  });
});

describe("the pairing flow", () => {
  const step = (
    outcomes: readonly PairingOutcome[],
    options: { stage?: NodeStage; started?: string[]; confirmed?: string | null } = {},
  ) =>
    pairingStep({
      stage: options.stage ?? ONLINE,
      outcomes,
      started: new Set(options.started ?? []),
      confirmed: options.confirmed ?? null,
    }).step;

  it("shows the node until it is online, then the machines", () => {
    expect(step([], { stage: { kind: "signIn", authUrl: null } })).toBe("node");
    expect(step([], { stage: { kind: "off" } })).toBe("node");
    expect(step([])).toBe("pick");
  });

  it("compares while a pairing is under way, whatever the node does meanwhile", () => {
    const active = pairingOutcomes([pairing({ state: "pending" })], NONE);
    expect(step(active)).toBe("compare");
    expect(step(active, { stage: { kind: "suspended" } })).toBe("compare");
  });

  it("shows how a pairing it started ended, but not one from before it opened", () => {
    const expired = pairingOutcomes([pairing({ request_id: "r1", state: "expired" })], NONE);
    expect(step(expired)).toBe("pick");
    expect(step(expired, { started: ["r1"] })).toBe("ended");
  });

  it("is done once the pairing it confirmed completes, and not on a failure", () => {
    const complete = pairingOutcomes([pairing({ request_id: "r1", state: "complete" })], NONE);
    expect(step(complete, { started: ["r1"], confirmed: "r1" })).toBe("done");
    const failed = pairingOutcomes([pairing({ request_id: "r1", state: "error" })], NONE);
    expect(step(failed, { started: ["r1"], confirmed: "r1" })).toBe("ended");
  });
});

describe("the node before picking a machine", () => {
  it("is ready only once it is online", () => {
    expect(nodeReady({ stage: { kind: "online", warning: null } })).toBe(true);
    expect(nodeReady({ stage: { kind: "online", warning: "no IPv4" } })).toBe(true);
    for (const stage of [
      { kind: "starting" },
      { kind: "off" },
      { kind: "signIn", authUrl: null },
      { kind: "approval" },
      { kind: "suspended" },
      { kind: "networkUnavailable" },
      { kind: "failed", detail: null },
      { kind: "policy", detail: null },
      { kind: "startFailed", failure: { code: "state_unreadable", detail: null } },
    ] satisfies NodeStage[]) {
      expect(nodeReady({ stage })).toBe(false);
    }
  });
});

describe("the pairings a flow owns", () => {
  const owner = () => {
    const cancelled: string[] = [];
    // Each test its own registry: one test's pairings are not another's.
    const ownership = pairingOwnership((requestId) => cancelled.push(requestId), pairingOwners());
    return { cancelled, ownership };
  };

  it("cancels its unfinished pairings when it goes, and nothing before", () => {
    const { cancelled, ownership } = owner();
    expect(ownership.started("r1")).toBe(true);
    expect(ownership.started("r2")).toBe(true);
    expect(cancelled).toEqual([]);
    ownership.leave();
    expect(cancelled).toEqual(["r1", "r2"]);
  });

  it("leaves a pairing whose confirm is out", () => {
    const { cancelled, ownership } = owner();
    ownership.started("r1");
    ownership.started("r2");
    ownership.confirming("r2", true);
    ownership.leave();
    expect(cancelled).toEqual(["r1"]);
  });

  it("cancels a pairing whose confirm failed, whether it went before or after", () => {
    const before = owner();
    before.ownership.started("r1");
    before.ownership.confirming("r1", true);
    before.ownership.confirming("r1", false);
    expect(before.cancelled).toEqual([]);
    before.ownership.leave();
    expect(before.cancelled).toEqual(["r1"]);

    const after = owner();
    after.ownership.started("r1");
    after.ownership.confirming("r1", true);
    after.ownership.leave();
    expect(after.cancelled).toEqual([]);
    after.ownership.confirming("r1", false);
    expect(after.cancelled).toEqual(["r1"]);
  });

  it("keeps the newer confirm when an older one fails", () => {
    const { cancelled, ownership } = owner();
    ownership.started("r1");
    ownership.started("r2");
    ownership.confirming("r1", true);
    ownership.confirming("r2", true);
    ownership.confirming("r1", false);
    ownership.leave();
    expect(cancelled).toEqual(["r1"]);
  });

  it("cancels each pairing once, and owns the pairings it starts when shown again", () => {
    const { cancelled, ownership } = owner();
    ownership.started("r1");
    ownership.leave();
    ownership.enter();
    expect(ownership.started("r2")).toBe(true);
    expect(cancelled).toEqual(["r1"]);
    ownership.leave();
    expect(cancelled).toEqual(["r1", "r2"]);
  });

  it("cancels a pairing that started after it went, and does not keep it", () => {
    const { cancelled, ownership } = owner();
    ownership.leave();
    expect(ownership.started("r1")).toBe(false);
    expect(cancelled).toEqual(["r1"]);
  });
});

describe("the pairings every flow owns", () => {
  it("lets no flow take another's pairing as left over, nor cancel it when it goes", () => {
    const owners = pairingOwners();
    const firstCancelled: string[] = [];
    const secondCancelled: string[] = [];
    const first = pairingOwnership((requestId) => firstCancelled.push(requestId), owners);
    const second = pairingOwnership((requestId) => secondCancelled.push(requestId), owners);
    first.started("r1");
    const onScreen = { step: "compare" as const, pairing: pairing({ request_id: "r1" }) };
    expect(leftoverOf(onScreen, owners.all())).toBeNull();
    second.leave();
    expect(firstCancelled).toEqual([]);
    expect(secondCancelled).toEqual([]);
    expect(first.owned()).toEqual(new Set(["r1"]));
    expect(second.owned()).toEqual(new Set());
  });

  it("keeps a leftover two flows take at once with the first, and the other never cancels it", () => {
    const owners = pairingOwners();
    const firstCancelled: string[] = [];
    const secondCancelled: string[] = [];
    const first = pairingOwnership((requestId) => firstCancelled.push(requestId), owners);
    const second = pairingOwnership((requestId) => secondCancelled.push(requestId), owners);
    // Both saw it as left over before either took it.
    expect(first.started("r9")).toBe(true);
    expect(second.started("r9")).toBe(false);
    second.leave();
    expect(owners.all()).toEqual(new Set(["r9"]));
    expect(secondCancelled).toEqual([]);
    first.leave();
    expect(firstCancelled).toEqual(["r9"]);
  });

  it("leaves a pairing that started after it went to the flow that took it meanwhile", () => {
    const owners = pairingOwners();
    const cancelled: string[] = [];
    const gone = pairingOwnership((requestId) => cancelled.push(requestId), owners);
    const other = pairingOwnership(() => undefined, owners);
    gone.leave();
    // Status showed it first; the other flow took it as left over before this start answered.
    other.started("r5");
    expect(gone.started("r5")).toBe(false);
    expect(cancelled).toEqual([]);
    expect(other.owned()).toEqual(new Set(["r5"]));
  });

  it("forgets a pairing it cancelled once its window has passed", () => {
    vi.useFakeTimers();
    try {
      const owners = pairingOwners();
      const flow = pairingOwnership(() => undefined, owners);
      flow.started("r9");
      flow.leave();
      expect(owners.all()).toEqual(new Set(["r9"]));
      vi.advanceTimersByTime(130_000);
      expect(owners.all()).toEqual(new Set());
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets go of a pairing whose confirm is out when it goes, without cancelling it", () => {
    const owners = pairingOwners();
    const cancelled: string[] = [];
    const flow = pairingOwnership((requestId) => cancelled.push(requestId), owners);
    flow.started("r1");
    flow.confirming("r1", true);
    flow.leave();
    expect(owners.all()).toEqual(new Set());
    expect(cancelled).toEqual([]);
    // Its confirm failed after the flow went: cancelled then.
    flow.confirming("r1", false);
    expect(cancelled).toEqual(["r1"]);
  });

  it("counts a pairing a flow took over as its own until it goes, telling every reader", () => {
    const owners = pairingOwners();
    let changes = 0;
    owners.subscribe(() => (changes += 1));
    const flow = pairingOwnership(() => undefined, owners);
    flow.started("r9");
    expect(flow.owned()).toEqual(new Set(["r9"]));
    expect(changes).toBe(1);
    flow.leave();
    expect(flow.owned()).toEqual(new Set());
    // Cancelled, and kept from every flow while the cancel is on its way.
    expect(owners.all()).toEqual(new Set(["r9"]));
    expect(
      leftoverOf({ step: "compare", pairing: pairing({ request_id: "r9" }) }, owners.all()),
    ).toBeNull();
    expect(changes).toBe(2);
  });
});

describe("the step a frame follows", () => {
  it("splits comparing by the machine's answer: approve while pending, confirm once approved", () => {
    expect(flowStepOf({ step: "compare", pairing: pairing({ state: "pending" }) })).toBe("approve");
    expect(flowStepOf({ step: "compare", pairing: pairing({ state: "approved" }) })).toBe(
      "confirm",
    );
  });

  it("reports every other step as it is", () => {
    expect(flowStepOf({ step: "node" })).toBe("node");
    expect(flowStepOf({ step: "pick" })).toBe("pick");
    const complete = pairing({ state: "complete" });
    expect(flowStepOf({ step: "done", pairing: complete })).toBe("done");
    expect(flowStepOf({ step: "ended", outcome: { kind: "paired", pairing: complete } })).toBe(
      "ended",
    );
  });
});

describe("a pairing the flow did not start", () => {
  it("is the one on screen waiting for the machine, until the flow takes it", () => {
    const leftover = pairing({ request_id: "r9", state: "pending" });
    expect(leftoverOf({ step: "compare", pairing: leftover }, new Set())).toBe("r9");
    expect(leftoverOf({ step: "compare", pairing: leftover }, new Set(["r9"]))).toBeNull();
    expect(leftoverOf({ step: "pick" }, new Set())).toBeNull();
  });

  it("is never one the machine approved, which the user may have confirmed elsewhere", () => {
    const approved = pairing({ request_id: "r9", state: "approved" });
    expect(leftoverOf({ step: "compare", pairing: approved }, new Set())).toBeNull();
  });
});
