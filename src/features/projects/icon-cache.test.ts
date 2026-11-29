import type { ProjectIconAsset } from "@melonsmasher/noli-contracts";

import { PROJECT_ICON_BATCH, type ProjectIconWrite, type StoredProjectIcon } from "../../data";
import { STRESS_ICONS } from "../inbox/stress/icons";
import { ManualIconClock } from "./__fixtures__/icon-cache";
import {
  ICON_REFRESH_MS,
  ProjectIconCache,
  UNOBSERVED_FALLBACKS,
  UNOBSERVED_ICONS,
  type IconSource,
} from "./icon-cache";
import type { IconCheckout } from "./model/icons";

const NOLI: IconCheckout = {
  machineId: "mac",
  projectId: "p1",
  path: "/src/noli",
  repositoryKey: "git:noli",
  cloning: false,
};
const LAPTOP: IconCheckout = { ...NOLI, machineId: "laptop", projectId: "q1", path: "/w/noli" };
const ICON = STRESS_ICONS.p0!;
/** The same image after the source changed: a new source hash and new variants. */
const CHANGED: ProjectIconAsset = {
  ...STRESS_ICONS.p1!,
  path: ICON.path,
};

/** A fake machine fleet and its phone store, recording what the cache asked. */
class FakeSource implements IconSource {
  readonly onlineMachines = new Set<string>(["mac"]);
  readonly namespaces = new Map<string, string | null>();
  readonly stored = new Map<string, Map<string, StoredProjectIcon>>();
  readonly answers = new Map<string, unknown>();
  readonly reads: string[] = [];
  readonly loads: string[] = [];
  readonly saves: { machineId: string; projectId: string; write: ProjectIconWrite }[] = [];
  readonly pruned: { machineId: string; projectIds: readonly string[] }[] = [];
  activeNow = true;
  now = () => 0;
  private readonly serverListeners = new Set<() => void>();
  private readonly clearedListeners = new Set<() => void>();

  online = (machineId: string) => this.onlineMachines.has(machineId);
  namespace = (machineId: string) =>
    this.namespaces.has(machineId) ? this.namespaces.get(machineId)! : `ns:${machineId}`;
  subscribeServers = (listener: () => void) => {
    this.serverListeners.add(listener);
    return () => this.serverListeners.delete(listener);
  };
  subscribeCleared = (listener: () => void) => {
    this.clearedListeners.add(listener);
    return () => this.clearedListeners.delete(listener);
  };
  active = () => this.activeNow;
  subscribeActive = () => () => undefined;
  /** While set, store reads are answered (with what is stored now) only on `releaseLoads`. */
  holdLoads = false;
  private readonly heldLoads: (() => void)[] = [];
  load = (machineId: string, projectIds: readonly string[]) => {
    this.loads.push(`${machineId}/${projectIds.join(",")}`);
    const rows = this.stored.get(machineId);
    const answer = new Map(
      projectIds.flatMap((id) => (rows?.has(id) ? [[id, rows.get(id)!] as const] : [])),
    );
    if (!this.holdLoads) return Promise.resolve(answer);
    return new Promise<Map<string, StoredProjectIcon>>((resolve) =>
      this.heldLoads.push(() => resolve(answer)),
    );
  };
  releaseLoads() {
    this.holdLoads = false;
    for (const release of this.heldLoads.splice(0)) release();
  }
  /** As the store answers it: the newest accepted asset of the repository, with its supplier. */
  shared = (_machineId: string, repositoryKey: string, accept: (asset: unknown) => boolean) => {
    const candidates = [...this.stored].flatMap(([machineId, rows]) =>
      [...rows]
        .filter(([, row]) => row.repositoryKey === repositoryKey && row.asset !== null)
        .map(([projectId, row]) => ({ ...row, machineId, projectId })),
    );
    candidates.sort((x, y) => y.checkedMs - x.checkedMs);
    return Promise.resolve(candidates.find((row) => accept(row.asset)) ?? null);
  };
  read = (machineId: string, projectId: string) => {
    this.reads.push(`${machineId}/${projectId}`);
    const answer = this.answers.get(`${machineId}/${projectId}`);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer ?? null);
  };
  save = (machineId: string, projectId: string, write: ProjectIconWrite) => {
    this.saves.push({ machineId, projectId, write });
    this.put(machineId, projectId, write.path, write.repositoryKey, write.asset);
    return Promise.resolve();
  };
  prune = (machineId: string, projectIds: readonly string[]) => {
    this.pruned.push({ machineId, projectIds });
    const rows = this.stored.get(machineId);
    for (const projectId of [...(rows?.keys() ?? [])]) {
      if (!projectIds.includes(projectId)) rows!.delete(projectId);
    }
    return Promise.resolve();
  };

  store(checkout: IconCheckout, asset: unknown) {
    this.put(checkout.machineId, checkout.projectId, checkout.path, checkout.repositoryKey, asset);
  }

  private put(
    machineId: string,
    projectId: string,
    path: string,
    repositoryKey: string | null,
    asset: unknown,
  ) {
    const machine = this.stored.get(machineId) ?? new Map<string, StoredProjectIcon>();
    machine.set(projectId, { path, repositoryKey, asset, checkedMs: this.now() });
    this.stored.set(machineId, machine);
  }

  setOnline(machineId: string, online: boolean) {
    if (online) this.onlineMachines.add(machineId);
    else this.onlineMachines.delete(machineId);
    this.serversChanged();
  }

  serversChanged() {
    for (const listener of this.serverListeners) listener();
  }

  clear() {
    this.stored.clear();
    for (const listener of this.clearedListeners) listener();
  }
}

let source: FakeSource;
let clock: ManualIconClock;
let cache: ProjectIconCache;

beforeEach(() => {
  source = new FakeSource();
  clock = new ManualIconClock();
  source.now = () => clock.time;
  cache = new ProjectIconCache(source, clock);
});
afterEach(() => cache.dispose());

/** Lets queued passes run and their promises settle. */
async function settle(ms = 0) {
  for (let round = 0; round < 4; round++) {
    clock.advance(ms);
    ms = 0;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function show(checkout: IconCheckout = NOLI) {
  const changes = { count: 0 };
  const stop = cache.subscribe(checkout, () => changes.count++);
  return { changes, stop };
}

describe("project icons on the phone", () => {
  it("shows the stored icon at once, offline, without asking the machine", async () => {
    source.setOnline("mac", false);
    source.store(NOLI, ICON);
    show();
    await settle();
    expect(cache.get(NOLI)).toEqual(ICON);
    expect(source.reads).toEqual([]);
  });

  it("asks the machine on a miss, shows and stores its answer", async () => {
    source.answers.set("mac/p1", ICON);
    const { changes } = show();
    await settle();
    expect(source.reads).toEqual(["mac/p1"]);
    expect(cache.get(NOLI)).toEqual(ICON);
    // Told twice: no fallback either (the view stops being pending), then the answer.
    expect(changes.count).toBe(2);
    expect(source.saves).toEqual([
      {
        machineId: "mac",
        projectId: "p1",
        write: {
          path: NOLI.path,
          repositoryKey: NOLI.repositoryKey,
          sourceHash: ICON.source_hash,
          asset: ICON,
        },
      },
    ]);
  });

  it("asks each machine at most once a minute, on one timer for every badge", async () => {
    source.answers.set("mac/p1", ICON);
    show();
    show();
    await settle();
    show();
    await settle(ICON_REFRESH_MS - 1);
    expect(source.reads).toEqual(["mac/p1"]);
    await settle(1);
    expect(source.reads).toEqual(["mac/p1", "mac/p1"]);
    // Unchanged: no write, and badges keep the same value.
    expect(source.saves).toHaveLength(1);
  });

  it("keeps the stored icon while its source hash is unchanged, replaces it when it changes", async () => {
    source.store(NOLI, ICON);
    source.answers.set("mac/p1", ICON);
    const { changes } = show();
    await settle();
    const first = cache.get(NOLI);
    expect(first).toEqual(ICON);
    expect(source.saves).toEqual([]);
    source.answers.set("mac/p1", CHANGED);
    await settle(ICON_REFRESH_MS);
    expect(cache.get(NOLI)).toEqual(CHANGED);
    expect(cache.get(NOLI)).not.toBe(first);
    expect(changes.count).toBe(2);
    expect(source.saves.map((save) => save.write.sourceHash)).toEqual([CHANGED.source_hash]);
  });

  it("removes the icon when the machine says the checkout has none", async () => {
    source.store(NOLI, ICON);
    source.setOnline("mac", false);
    show();
    await settle();
    expect(cache.get(NOLI)).toEqual(ICON);
    source.setOnline("mac", true);
    await settle();
    expect(cache.get(NOLI)).toBeNull();
    expect(source.saves.map((save) => save.write)).toEqual([
      { path: NOLI.path, repositoryKey: NOLI.repositoryKey, sourceHash: null, asset: null },
    ]);
  });

  it("shows the repository's icon from another checkout while this one has none", async () => {
    source.store(NOLI, null);
    source.store(LAPTOP, ICON);
    source.setOnline("mac", false);
    show();
    await settle();
    expect(cache.get(NOLI)).toEqual(ICON);
    // Another checkout's fresh answer replaces the fallback for every badge of the repository.
    source.setOnline("laptop", true);
    source.answers.set("laptop/q1", CHANGED);
    show(LAPTOP);
    await settle();
    expect(cache.get(LAPTOP)).toEqual(CHANGED);
    expect(cache.get(NOLI)).toEqual(CHANGED);
  });

  it("never shows a stored icon of another checkout under the same project id", async () => {
    source.store(NOLI, ICON);
    source.setOnline("mac", false);
    const moved: IconCheckout = { ...NOLI, path: "/src/noli-moved", repositoryKey: null };
    show(moved);
    await settle();
    expect(cache.get(moved)).toBeNull();
  });

  it("ignores an answer that isn't a generated icon and keeps the last one", async () => {
    source.store(NOLI, ICON);
    source.answers.set("mac/p1", { ...ICON, variants: ICON.variants.slice(1) });
    show();
    await settle();
    expect(cache.get(NOLI)).toEqual(ICON);
    expect(source.saves).toEqual([]);
  });

  it("doesn't trust a stored copy that isn't a generated icon", async () => {
    source.setOnline("mac", false);
    source.store(NOLI, { ...ICON, source_hash: "not a hash" });
    show();
    await settle();
    expect(cache.get(NOLI)).toBeNull();
  });

  it("keeps the last icon when a read fails, and asks again a minute later", async () => {
    source.store(NOLI, ICON);
    source.answers.set("mac/p1", new Error("dropped"));
    show();
    await settle();
    expect(cache.get(NOLI)).toEqual(ICON);
    source.answers.set("mac/p1", CHANGED);
    await settle(ICON_REFRESH_MS);
    expect(cache.get(NOLI)).toEqual(CHANGED);
  });

  it("asks a machine as soon as it reconnects", async () => {
    source.answers.set("mac/p1", ICON);
    show();
    await settle();
    source.setOnline("mac", false);
    source.answers.set("mac/p1", CHANGED);
    source.setOnline("mac", true);
    await settle();
    expect(source.reads).toEqual(["mac/p1", "mac/p1"]);
    expect(cache.get(NOLI)).toEqual(CHANGED);
  });

  it("asks nothing for a clone in progress or while the app is in the background", async () => {
    show({ ...NOLI, cloning: true });
    await settle();
    source.activeNow = false;
    show({ ...NOLI, projectId: "p2", path: "/src/p2" });
    await settle();
    expect(source.reads).toEqual([]);
  });

  it("forgets every stored icon on Clear cache and asks the machines again", async () => {
    source.store(NOLI, ICON);
    source.setOnline("mac", false);
    const { changes } = show();
    await settle();
    source.clear();
    await settle();
    expect(cache.get(NOLI)).toBeNull();
    expect(changes.count).toBe(2);
  });

  it("prunes the projects a machine no longer lists", async () => {
    cache.prune("mac", ["p1"]);
    expect(source.pruned).toEqual([{ machineId: "mac", projectIds: ["p1"] }]);
  });

  it("stops its timer once no badge is shown", async () => {
    source.answers.set("mac/p1", ICON);
    const { stop } = show();
    await settle();
    stop();
    await settle(ICON_REFRESH_MS * 3);
    expect(source.reads).toEqual(["mac/p1"]);
  });

  describe("review regressions", () => {
    const BOX: IconCheckout = { ...NOLI, machineId: "box", projectId: "r1", path: "/b/noli" };

    /** NOLI has no icon of its own; the laptop's (newest) and the box's (older) are stored. */
    async function fallbackFromLaptop() {
      source.setOnline("mac", false);
      source.store(NOLI, null);
      source.store(BOX, CHANGED);
      clock.advance(1);
      source.store(LAPTOP, ICON);
      show();
      await settle();
      expect(cache.get(NOLI)).toEqual(ICON);
    }

    it("chooses the fallback again when the checkout supplying it is pruned", async () => {
      await fallbackFromLaptop();
      cache.prune("laptop", []);
      await settle();
      expect(cache.get(NOLI)).toEqual(CHANGED);
    });

    it("retires a forgotten machine's fallback", async () => {
      await fallbackFromLaptop();
      source.stored.delete("laptop");
      source.namespaces.set("laptop", null);
      source.serversChanged();
      await settle();
      expect(cache.get(NOLI)).toEqual(CHANGED);
    });

    it("drops what it read under a replaced server and reads the new one's", async () => {
      source.setOnline("mac", false);
      source.store(NOLI, ICON);
      show();
      await settle();
      expect(cache.get(NOLI)).toEqual(ICON);
      // The machine answers as another server: a new, empty namespace.
      source.stored.delete("mac");
      source.namespaces.set("mac", "ns:mac:replaced");
      source.serversChanged();
      await settle();
      expect(cache.get(NOLI)).toBeNull();
      expect(source.loads).toEqual(["mac/p1", "mac/p1"]);
    });

    it(`keeps at most ${UNOBSERVED_ICONS} icons no badge shows, and keeps their refresh cadence`, async () => {
      const checkouts = Array.from({ length: UNOBSERVED_ICONS + 2 }, (_, index) => ({
        ...NOLI,
        projectId: `p${index}`,
        path: `/src/p${index}`,
        repositoryKey: null,
      }));
      for (const checkout of checkouts) {
        source.answers.set(`mac/${checkout.projectId}`, ICON);
        const { stop } = show(checkout);
        await settle();
        stop();
      }
      expect(cache.get(checkouts[0]!)).toBeNull();
      expect(cache.get(checkouts[1]!)).toBeNull();
      expect(cache.get(checkouts[2]!)).toEqual(ICON);
      expect(cache.get(checkouts.at(-1)!)).toEqual(ICON);
      // Shown again within its minute: back from the store, the machine isn't asked again.
      show(checkouts[0]);
      await settle();
      expect(cache.get(checkouts[0]!)).toEqual(ICON);
      expect(source.reads.filter((read) => read === "mac/p0")).toHaveLength(1);
      expect(source.loads.filter((load) => load === "mac/p0")).toHaveLength(2);
    });

    it(`keeps at most ${UNOBSERVED_FALLBACKS} repository fallbacks no badge shows`, async () => {
      source.setOnline("mac", false);
      const checkouts = Array.from({ length: UNOBSERVED_FALLBACKS + 2 }, (_, index) => {
        const own: IconCheckout = {
          ...NOLI,
          projectId: `p${index}`,
          path: `/src/p${index}`,
          repositoryKey: `git:r${index}`,
        };
        source.store(own, null);
        source.store({ ...own, machineId: "laptop", projectId: `q${index}` }, ICON);
        return own;
      });
      for (const checkout of checkouts) {
        const { stop } = show(checkout);
        await settle();
        expect(cache.get(checkout)).toEqual(ICON);
        stop();
      }
      expect(cache.get(checkouts[0]!)).toBeNull();
      expect(cache.get(checkouts[1]!)).toBeNull();
      expect(cache.get(checkouts.at(-1)!)).toEqual(ICON);
      show(checkouts[0]);
      await settle();
      expect(cache.get(checkouts[0]!)).toEqual(ICON);
    });

    it("lets an evicted icon go entirely: no entry's view keeps it", async () => {
      const checkouts = Array.from({ length: UNOBSERVED_ICONS + 1 }, (_, index) => ({
        ...NOLI,
        projectId: `p${index}`,
        path: `/src/p${index}`,
        repositoryKey: null,
      }));
      // Each its own image (a copy), so reachability is per checkout.
      const assets = checkouts.map(() => structuredClone(ICON));
      for (const [index, checkout] of checkouts.entries()) {
        source.answers.set(`mac/${checkout.projectId}`, assets[index]);
        const { stop } = show(checkout);
        await settle();
        stop();
      }
      const held = cache.retainedAssets();
      expect(held.has(assets[0]!)).toBe(false);
      expect(held.has(assets.at(-1)!)).toBe(true);
      expect(held.size).toBe(UNOBSERVED_ICONS);
    });

    it("reads the store once for every badge mounted in the same commit", async () => {
      source.setOnline("mac", false);
      const checkouts = Array.from({ length: 20 }, (_, index) => ({
        ...NOLI,
        projectId: `p${index}`,
        path: `/src/p${index}`,
        repositoryKey: null,
      }));
      for (const checkout of checkouts) source.store(checkout, ICON);
      for (const checkout of checkouts) show(checkout);
      await settle();
      expect(source.loads).toEqual([
        `mac/${checkouts.map((checkout) => checkout.projectId).join(",")}`,
      ]);
      for (const checkout of checkouts) expect(cache.get(checkout)).toEqual(ICON);
    });

    it(`splits a larger commit into reads of at most ${PROJECT_ICON_BATCH}`, async () => {
      source.setOnline("mac", false);
      for (let index = 0; index < PROJECT_ICON_BATCH + 5; index++) {
        show({ ...NOLI, projectId: `p${index}`, path: `/src/p${index}`, repositoryKey: null });
      }
      await settle();
      expect(source.loads.map((load) => load.split(",").length)).toEqual([PROJECT_ICON_BATCH, 5]);
    });

    it("drops a store read and refresh begun under a namespace that was retired meanwhile", async () => {
      // The old namespace holds the icon; the machine now answers another one.
      source.store(NOLI, ICON);
      source.answers.set("mac/p1", CHANGED);
      source.holdLoads = true;
      const { stop } = show();
      // The pass starts a refresh, which waits for the store read still held.
      await settle();
      expect(source.loads).toEqual(["mac/p1"]);
      stop();
      // The machine answers as another server: a new, empty namespace.
      source.stored.delete("mac");
      source.namespaces.set("mac", "ns:mac:replaced");
      source.serversChanged();
      source.releaseLoads();
      await settle(ICON_REFRESH_MS);
      // Nothing of the old read went anywhere: no read on its behalf, no write, nothing held.
      expect(source.reads).toEqual([]);
      expect(source.saves).toEqual([]);
      expect(cache.retainedAssets().size).toBe(0);
      expect(cache.get(NOLI)).toBeNull();
      // Shown again, it reads the new namespace afresh.
      show();
      await settle();
      expect(source.loads).toEqual(["mac/p1", "mac/p1"]);
      expect(cache.get(NOLI)).toEqual(CHANGED);
      expect(source.saves.map((save) => save.write.sourceHash)).toEqual([CHANGED.source_hash]);
    });

    it("keeps reading for a badge still shown when its namespace changes", async () => {
      source.setOnline("mac", false);
      source.store(NOLI, ICON);
      source.holdLoads = true;
      show();
      await settle();
      source.namespaces.set("mac", "ns:mac:replaced");
      source.serversChanged();
      source.releaseLoads();
      await settle();
      // The read started for the new namespace completes (the badge isn't left pending).
      expect(cache.view(NOLI)).toEqual(ICON);
    });
  });
});
