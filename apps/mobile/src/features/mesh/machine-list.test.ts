import {
  BearerConnectionTarget,
  type ConnectionCatalogEntry,
} from "@noli/client-runtime/connection";
import { EnvironmentId } from "@noli/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import type { NodeStatus } from "../../../modules/noli-mesh";
import type { PendingMachine } from "../../connection/mesh/follower";
import type { StoredMachine } from "../../connection/mesh/machines-document";
import {
  canHandOver,
  machineDescription,
  meshBindingOf,
  meshMachines,
  ownEntry,
} from "./machine-list";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const D = "d".repeat(64);
const envA = EnvironmentId.make("environment-a");
const envOld = EnvironmentId.make("environment-old");
const envOther = EnvironmentId.make("environment-other");

const entry = (
  environmentId: EnvironmentId,
  connectionId: string,
  label: string,
  enabled = true,
): ConnectionCatalogEntry => ({
  target: new BearerConnectionTarget({ environmentId, label, connectionId }),
  profile: Option.none(),
  enabled,
});

const stored = (
  instanceId: string,
  environmentId: EnvironmentId,
  label: string,
  enabled = true,
): StoredMachine => ({ instanceId, environmentId, label, enabled });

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

const NO_PENDING: ReadonlyMap<string, PendingMachine> = new Map();

const removing = (instanceId: string, environmentId: EnvironmentId, label = "Studio") => ({
  instanceId,
  environmentId,
  label,
});

describe("the Noli Mesh machines in Settings", () => {
  it("joins a paired machine to its registration, with its presence and switch", () => {
    const list = meshMachines({
      status: status({
        servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }],
        peers: [{ peer_id: "peer-a", instance_id: A, name: "studio", online: true, paired: true }],
      }),
      entries: new Map([
        [envA, entry(envA, `mesh:${A}`, "Studio label", false)],
        [envOther, entry(envOther, "saved-elsewhere", "Not Mesh")],
      ]),
      stored: [stored(A, envA, "Studio label", false)],
      pending: NO_PENDING,
    });
    expect(list.machines).toEqual([
      {
        instanceId: A,
        name: "studio",
        presence: "online",
        paired: true,
        state: { kind: "registered", environmentId: envA, enabled: false },
      },
    ]);
    expect(machineDescription(list.machines[0]!, "Connected")).toBe("Online · Off");
  });

  it("lists registered machines by their saved label before the node has reported", () => {
    const list = meshMachines({
      status: null,
      entries: new Map([[envA, entry(envA, `mesh:${A}`, "Studio")]]),
      stored: [stored(A, envA, "Studio")],
      pending: NO_PENDING,
    });
    expect(list.machines[0]).toMatchObject({ name: "Studio", presence: "unknown", paired: null });
    expect(machineDescription(list.machines[0]!, "Offline")).toBe("Offline");
  });

  it("says when Mesh Core no longer pairs a registered machine", () => {
    const list = meshMachines({
      status: status({}),
      entries: new Map([[envA, entry(envA, `mesh:${A}`, "Studio")]]),
      stored: [stored(A, envA, "Studio")],
      pending: NO_PENDING,
    });
    expect(list.machines[0]?.paired).toBe(false);
    expect(machineDescription(list.machines[0]!, "Connected")).toMatch(/No longer paired/);
  });

  it("shows paired machines with no registration: denied, waiting, or setting up", () => {
    const pending = new Map<string, PendingMachine>([
      [B, { instanceId: B, name: "laptop", reason: "denied" }],
      [
        C,
        {
          instanceId: C,
          name: "studio",
          reason: "waiting",
          holder: { instanceId: A, environmentId: envA, label: "Studio" },
        },
      ],
    ]);
    const list = meshMachines({
      status: status({
        servers: [
          { instance_id: B, peer_id: "peer-b", name: "laptop" },
          { instance_id: C, peer_id: "peer-c", name: "studio" },
          { instance_id: D, peer_id: "peer-d", name: "desk" },
        ],
      }),
      entries: new Map([[envA, entry(envA, `mesh:${A}`, "Older studio")]]),
      stored: [stored(A, envA, "Older studio")],
      pending,
    });
    expect(list.machines.map((row) => [row.name, row.state.kind])).toEqual([
      ["desk", "settingUp"],
      ["laptop", "denied"],
      ["Older studio", "registered"],
      ["studio", "waiting"],
    ]);
    const waiting = list.machines.find((row) => row.instanceId === C)!;
    expect(canHandOver(waiting.state)).toBe(true);
    expect(machineDescription(waiting, null)).toBe(
      "Waiting: it reports the same environment as Studio, which this device keeps data for.",
    );
    expect(machineDescription(list.machines[1]!, null)).toBe(
      "This machine no longer accepts this device.",
    );
  });

  it("offers the hand-over only while the older record's machine is not online", () => {
    // Still paired (a reinstalled machine's old pin stays), but offline: offered.
    const holder = { instanceId: A, environmentId: envA, label: "Studio" };
    expect(canHandOver({ kind: "waiting", holder, holderOnline: false })).toBe(true);
    expect(canHandOver({ kind: "waiting", holder, holderOnline: true })).toBe(false);
    expect(canHandOver({ kind: "waiting", holder: null, holderOnline: false })).toBe(false);
    expect(canHandOver({ kind: "denied" })).toBe(false);
    expect(
      machineDescription(
        {
          instanceId: C,
          name: "studio",
          presence: "unknown",
          paired: true,
          state: { kind: "waiting", holder, holderOnline: true },
        },
        null,
      ),
    ).toMatch(/Studio is online, so it is another machine/);
  });

  it("lists a machine's earlier environment under the machine's current name", () => {
    const list = meshMachines({
      status: status({ servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }] }),
      entries: new Map([
        [envOld, entry(envOld, `mesh-retired:${A}:${envOld}`, "Old label")],
        [envA, entry(envA, `mesh:${A}`, "Studio")],
      ]),
      stored: [stored(A, envA, "Studio")],
      pending: NO_PENDING,
    });
    expect(list.retired).toEqual([{ instanceId: A, environmentId: envOld, machineName: "studio" }]);
    expect(list.machines).toHaveLength(1);
  });

  it("names a removal by the follower's binding, never a stale catalog entry's", () => {
    for (const connectionId of [`mesh-retired:${B}:${envA}`, `mesh:${B}`]) {
      const list = meshMachines({
        status: status({ servers: [] }),
        entries: new Map([[envA, entry(envA, connectionId, "Laptop")]]),
        stored: [],
        pending: NO_PENDING,
        forgetting: [removing(A, envA)],
      });
      expect(list.retired).toEqual([
        { instanceId: A, environmentId: envA, machineName: "Studio", deleting: true },
      ]);
    }
  });

  it("keeps a stored machine as itself when another machine's removal names its environment", () => {
    const list = meshMachines({
      status: status({ servers: [] }),
      entries: new Map(),
      stored: [stored(B, envA, "Laptop")],
      pending: NO_PENDING,
      forgetting: [removing(A, envA)],
    });
    expect(list.machines.map((row) => [row.instanceId, row.state.kind])).toEqual([
      [B, "registered"],
    ]);
    expect(list.retired).toEqual([
      { instanceId: A, environmentId: envA, machineName: "Studio", deleting: true },
    ]);
  });

  it("lists a machine paired again while its old data is still deleted, as waiting", () => {
    const list = meshMachines({
      status: status({ servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }] }),
      entries: new Map(),
      stored: [],
      pending: new Map([[A, { instanceId: A, name: "studio", reason: "waiting" as const }]]),
      forgetting: [removing(A, envA)],
    });
    expect(list.machines.map((row) => [row.instanceId, row.state.kind])).toEqual([[A, "waiting"]]);
    expect(list.retired).toEqual([
      { instanceId: A, environmentId: envA, machineName: "studio", deleting: true },
    ]);
  });

  it("reads the Mesh binding a catalog connection names", () => {
    expect(meshBindingOf(entry(envA, `mesh:${A}`, "Studio"), envA)).toEqual({
      kind: "machine",
      instanceId: A,
    });
    expect(meshBindingOf(entry(envA, `mesh-retired:${A}:${envA}`, "Studio"), envA)).toEqual({
      kind: "retired",
      instanceId: A,
    });
    expect(meshBindingOf(entry(envA, "desktop-local", "Studio"), envA)).toBeNull();
  });

  it("lists a removal only the follower knows of, so it can be tried again", () => {
    const list = meshMachines({
      // Mesh Core still pairs it; its binding could not be registered again to be removed.
      status: status({ servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }] }),
      entries: new Map(),
      stored: [],
      pending: NO_PENDING,
      forgetting: [removing(A, envA)],
    });
    expect(list.machines).toEqual([]);
    expect(list.retired).toEqual([
      { instanceId: A, environmentId: envA, machineName: "studio", deleting: true },
    ]);
  });

  it("shows a removal the follower has not finished as still deleting, not as a reset", () => {
    const list = meshMachines({
      status: status({ servers: [] }),
      entries: new Map([[envOld, entry(envOld, `mesh-retired:${A}:${envOld}`, "Studio")]]),
      stored: [],
      pending: NO_PENDING,
      forgetting: [removing(A, envOld)],
    });
    expect(list.retired).toEqual([
      { instanceId: A, environmentId: envOld, machineName: "Studio", deleting: true },
    ]);
  });

  it("shows a machine whose Forget has not finished as still deleting, not as paired", () => {
    const list = meshMachines({
      status: status({ servers: [] }),
      entries: new Map([[envA, entry(envA, `mesh:${A}`, "Studio")]]),
      stored: [{ ...stored(A, envA, "Studio"), forgetting: true }],
      pending: NO_PENDING,
      forgetting: [removing(A, envA)],
    });
    expect(list.machines).toEqual([]);
    expect(list.retired).toEqual([
      { instanceId: A, environmentId: envA, machineName: "Studio", deleting: true },
    ]);
  });

  it("lists a machine whose Forget Mesh Core refused only as that deletion", () => {
    const list = meshMachines({
      // Mesh Core still pairs it: its Forget did not get that far.
      status: status({ servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }] }),
      entries: new Map([[envA, entry(envA, `mesh:${A}`, "Studio")]]),
      stored: [],
      pending: NO_PENDING,
      forgetting: [removing(A, envA)],
    });
    expect(list.machines).toEqual([]);
    expect(list.retired).toEqual([
      { instanceId: A, environmentId: envA, machineName: "studio", deleting: true },
    ]);
  });

  it("tells a machine from before this phone's reset to be paired again, not forgotten", () => {
    const list = meshMachines({
      status: status({ servers: [], state_reset: "protected_key_missing" }),
      entries: new Map([[envA, entry(envA, `mesh:${A}`, "Studio")]]),
      stored: [stored(A, envA, "Studio")],
      pending: NO_PENDING,
    });
    expect(machineDescription(list.machines[0]!, null)).toMatch(/Pair it again to keep/);
  });

  it("tells machines with one name apart by their instance", () => {
    const list = meshMachines({
      status: status({
        servers: [
          { instance_id: B, peer_id: "peer-b", name: "studio" },
          { instance_id: C, peer_id: "peer-c", name: "studio" },
        ],
      }),
      entries: new Map(),
      stored: [],
      pending: NO_PENDING,
    });
    expect(list.machines.map((row) => row.name).sort()).toEqual(
      [`studio (${B.slice(0, 8)})`, `studio (${C.slice(0, 8)})`].sort(),
    );
  });

  it("lists a stored machine as registered before the registry installs it, and Forget knows", () => {
    // Its registration did not install, or a retired record still holds the environment there.
    const servers = [{ instance_id: A, peer_id: "peer-a", name: "studio" }];
    for (const entries of [
      new Map<EnvironmentId, ConnectionCatalogEntry>(),
      new Map([[envA, entry(envA, `mesh-retired:${B}:${envA}`, "Older studio")]]),
    ]) {
      const list = meshMachines({
        status: status({ servers }),
        entries,
        stored: [stored(A, envA, "Studio", false)],
        pending: NO_PENDING,
      });
      expect(list.machines).toEqual([
        {
          instanceId: A,
          name: "studio",
          presence: "unknown",
          paired: true,
          state: { kind: "registered", environmentId: envA, enabled: false },
        },
      ]);
      // The retired entry is stale: no "was reset" row beside the machine that holds the environment.
      expect(list.retired).toEqual([]);
    }
    const on = meshMachines({
      status: status({ servers }),
      entries: new Map(),
      stored: [stored(A, envA, "Studio")],
      pending: NO_PENDING,
    });
    // Switched on, it says it is setting up until the registry has a status line for it.
    expect(machineDescription(on.machines[0]!, null)).toBe("Setting up the connection.");
    expect(machineDescription(on.machines[0]!, "Connected")).toBe("Connected");
  });

  it("shows a machine only its own registration's status, not one still holding its environment", () => {
    const own = entry(envA, `mesh:${A}`, "Studio");
    for (const [held, expected] of [
      [own, own],
      [entry(envA, `mesh-retired:${B}:${envA}`, "Older studio"), undefined],
      // Taken over: the stored record names A, while the registry still holds B's.
      [entry(envA, `mesh:${B}`, "Laptop"), undefined],
    ] as const) {
      const entries = new Map([[envA, held]]);
      const [row] = meshMachines({
        status: null,
        entries,
        stored: [stored(A, envA, "Studio")],
        pending: NO_PENDING,
      }).machines;
      expect(ownEntry(entries, row!)).toBe(expected);
    }
  });

  it("follows the stored machine, not a registration the catalog still holds", () => {
    // The stored record moved it to another environment; the registry has not caught up.
    const list = meshMachines({
      status: null,
      entries: new Map([[envOld, entry(envOld, `mesh:${A}`, "Studio")]]),
      stored: [stored(A, envA, "Studio")],
      pending: NO_PENDING,
    });
    expect(list.machines.map((row) => row.state)).toEqual([
      { kind: "registered", environmentId: envA, enabled: true },
    ]);
  });

  it("lists a Forget not finished once, whether or not the registry installed the machine", () => {
    for (const entries of [
      new Map<EnvironmentId, ConnectionCatalogEntry>(),
      // A stale entry for the same environment names neither the row nor its retry.
      new Map([[envA, entry(envA, `mesh-retired:${B}:${envA}`, "Older studio")]]),
      new Map([[envA, entry(envA, `mesh:${B}`, "Laptop")]]),
    ]) {
      const list = meshMachines({
        // Mesh Core still pairs it, and the registry never installed it.
        status: status({ servers: [{ instance_id: A, peer_id: "peer-a", name: "studio" }] }),
        entries,
        stored: [{ ...stored(A, envA, "Studio"), forgetting: true }],
        pending: NO_PENDING,
        forgetting: [removing(A, envA)],
      });
      expect(list.machines).toEqual([]);
      expect(list.retired).toEqual([
        { instanceId: A, environmentId: envA, machineName: "studio", deleting: true },
      ]);
    }
  });
  it("lists a machine on an older Noli as such, with what to do", () => {
    const list = meshMachines({
      status: status({ servers: [{ instance_id: B, peer_id: "peer-b", name: "laptop" }] }),
      entries: new Map(),
      stored: [],
      pending: new Map([[B, { instanceId: B, name: "laptop", reason: "older" as const }]]),
    });
    expect(list.machines.map((row) => row.state)).toEqual([{ kind: "older" }]);
    expect(machineDescription(list.machines[0]!, null)).toBe(
      "This machine runs an older Noli. Update Noli on it to use it here.",
    );
  });
});
