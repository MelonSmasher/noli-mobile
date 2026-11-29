import type { NamespaceHandle } from "./context";
import {
  PROJECT_ICON_ASSET_BYTES,
  PROJECT_ICON_BATCH,
  PROJECT_ICON_BYTES,
  PROJECT_ICON_ROWS,
  ProjectIconTooLargeError,
  type ProjectIconWrite,
} from "./project-icons";
import type { Storage } from "./storage";
import { server, TestStorage } from "./testing/harness";

const HASH = "a".repeat(64);

function write(asset: unknown, repositoryKey: string | null = "git:noli", path = "/src/noli") {
  return {
    path,
    repositoryKey,
    sourceHash: asset === null ? null : HASH,
    asset,
  } satisfies ProjectIconWrite;
}

describe("the project icon store", () => {
  let harness: TestStorage;
  let storage: Storage;
  let mac: NamespaceHandle;
  let laptop: NamespaceHandle;

  beforeEach(async () => {
    harness = new TestStorage();
    storage = await harness.open();
    mac = await storage.bindServer(server("mac", "server-mac"));
    laptop = await storage.bindServer(server("laptop", "server-laptop"));
  });
  afterEach(async () => {
    await storage.close();
    harness.dispose();
  });

  const any = () => true;
  const get = async (ns: NamespaceHandle, projectId: string) =>
    (await storage.projectIcons.load(ns, [projectId])).get(projectId) ?? null;
  async function ids(ns: NamespaceHandle): Promise<string[]> {
    const rows = await harness.driver!.all<{ project_id: string }>(
      "SELECT project_id FROM project_icons WHERE ns = ? ORDER BY project_id",
      [ns.id],
    );
    return rows.map((row) => row.project_id);
  }

  it("keeps a checkout's observation across a restart, an asset or an authoritative null", async () => {
    await storage.projectIcons.put(mac, "p1", write({ icon: "noli" }));
    await storage.projectIcons.put(mac, "p2", write(null, null, "/src/scratch"));
    storage = await harness.reopen(storage);
    expect(await get(mac, "p1")).toEqual({
      path: "/src/noli",
      repositoryKey: "git:noli",
      asset: { icon: "noli" },
      checkedMs: harness.clock,
    });
    expect((await get(mac, "p2"))?.asset).toBeNull();
    expect(await get(laptop, "p1")).toBeNull();
  });

  it("replaces a checkout's observation in place", async () => {
    await storage.projectIcons.put(mac, "p1", write({ icon: 1 }));
    harness.clock += 1;
    await storage.projectIcons.put(mac, "p1", write({ icon: 2 }));
    expect(await ids(mac)).toEqual(["p1"]);
    expect((await get(mac, "p1"))?.asset).toEqual({ icon: 2 });
  });

  it("finds the newest icon of the same repository on any machine, never a null", async () => {
    await storage.projectIcons.put(mac, "p1", write({ icon: "mac" }));
    harness.clock += 1;
    await storage.projectIcons.put(laptop, "q1", write({ icon: "laptop" }));
    harness.clock += 1;
    await storage.projectIcons.put(laptop, "q2", write(null));
    expect(await storage.projectIcons.shared(mac, "git:noli", any)).toMatchObject({
      asset: { icon: "laptop" },
      machineId: "laptop",
      projectId: "q1",
    });
    await storage.projectIcons.put(laptop, "q1", write(null));
    expect(await storage.projectIcons.shared(laptop, "git:noli", any)).toMatchObject({
      asset: { icon: "mac" },
      machineId: "mac",
      projectId: "p1",
    });
    expect(await storage.projectIcons.shared(mac, "git:other", any)).toBeNull();
  });

  it("skips corrupt and rejected candidates for the newest valid one (review P2)", async () => {
    await storage.projectIcons.put(mac, "p1", write({ icon: "valid" }));
    harness.clock += 1;
    await storage.projectIcons.put(laptop, "q1", write({ icon: "rejected" }));
    harness.clock += 1;
    await storage.projectIcons.put(laptop, "q2", write({ icon: "corrupt" }));
    await harness.driver!.run("UPDATE project_icons SET asset = '{broken' WHERE project_id = 'q2'");
    const accept = (asset: unknown) => (asset as { icon: string }).icon !== "rejected";
    expect(await storage.projectIcons.shared(mac, "git:noli", accept)).toMatchObject({
      asset: { icon: "valid" },
      projectId: "p1",
    });
    expect(await storage.projectIcons.shared(mac, "git:noli", () => false)).toBeNull();
  });

  it("prunes the projects a machine no longer lists", async () => {
    await storage.projectIcons.put(mac, "p1", write({ icon: 1 }));
    await storage.projectIcons.put(mac, "p2", write({ icon: 2 }));
    await storage.projectIcons.put(laptop, "p2", write({ icon: 3 }));
    expect(await storage.projectIcons.prune(mac, ["p1"])).toBe(1);
    expect(await ids(mac)).toEqual(["p1"]);
    // Another machine's project with the same id is its own.
    expect(await ids(laptop)).toEqual(["p2"]);
  });

  it("keeps at most PROJECT_ICON_ROWS observations, dropping the oldest", async () => {
    for (let index = 0; index <= PROJECT_ICON_ROWS; index++) {
      harness.clock += 1;
      await storage.projectIcons.put(mac, `p${index}`, write(null));
    }
    const kept = await ids(mac);
    expect(kept).toHaveLength(PROJECT_ICON_ROWS);
    expect(kept).not.toContain("p0");
    expect(kept).toContain(`p${PROJECT_ICON_ROWS}`);
  });

  it("keeps at most PROJECT_ICON_BYTES of assets, dropping the oldest", async () => {
    const big = { icon: "x".repeat(PROJECT_ICON_ASSET_BYTES - 32) };
    const fit = Math.floor(PROJECT_ICON_BYTES / PROJECT_ICON_ASSET_BYTES);
    for (let index = 0; index <= fit; index++) {
      harness.clock += 1;
      await storage.projectIcons.put(mac, `p${index}`, write(big));
    }
    const kept = await ids(mac);
    expect(kept).toHaveLength(fit);
    expect(kept).not.toContain("p0");
  });

  it("refuses an asset beyond its bound", async () => {
    await expect(
      storage.projectIcons.put(mac, "p1", write({ icon: "x".repeat(PROJECT_ICON_ASSET_BYTES) })),
    ).rejects.toBeInstanceOf(ProjectIconTooLargeError);
  });

  it("goes with Clear cache and with a forgotten server; a stale handle writes nothing", async () => {
    await storage.projectIcons.put(mac, "p1", write({ icon: 1 }));
    await storage.projectIcons.put(laptop, "q1", write({ icon: 2 }));
    await storage.clearCache("keep");
    expect(await ids(mac)).toEqual([]);
    // The handle from before the clear is stale.
    expect(await storage.projectIcons.put(mac, "p1", write({ icon: 1 }))).toBe(false);
    const fresh = await storage.bindServer(server("laptop", "server-laptop"));
    await storage.projectIcons.put(fresh, "q1", write({ icon: 2 }));
    await storage.forgetServer(fresh.appIdentity, fresh.instanceId, "delete");
    const count = await harness.driver!.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM project_icons",
    );
    expect(count?.n).toBe(0);
  });

  it("drops a row whose asset no longer parses", async () => {
    await storage.projectIcons.put(mac, "p1", write({ icon: 1 }));
    await harness.driver!.run("UPDATE project_icons SET asset = '{broken'");
    expect(await get(mac, "p1")).toBeNull();
  });

  it(`reads up to ${PROJECT_ICON_BATCH} checkouts in one query, and no more`, async () => {
    await storage.projectIcons.put(mac, "p1", write({ icon: 1 }));
    await storage.projectIcons.put(mac, "p2", write(null));
    await storage.projectIcons.put(laptop, "p3", write({ icon: 3 }));
    const icons = await storage.projectIcons.load(mac, ["p1", "p2", "p3", "missing"]);
    expect([...icons.keys()].sort()).toEqual(["p1", "p2"]);
    expect(icons.get("p1")?.asset).toEqual({ icon: 1 });
    expect(await storage.projectIcons.load(mac, [])).toEqual(new Map());
    const many = Array.from({ length: PROJECT_ICON_BATCH + 1 }, (_, index) => `p${index}`);
    await expect(storage.projectIcons.load(mac, many)).rejects.toBeInstanceOf(RangeError);
  });
});
