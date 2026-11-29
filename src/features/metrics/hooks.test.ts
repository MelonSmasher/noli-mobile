import { crc32 } from "node:zlib";

import type { UsageProjectIcon } from "@melonsmasher/noli-contracts";

import type { AppData, ServerEntry } from "../../data";
import type { NamespaceHandle } from "../../storage/context";
import { utf8Length } from "../../storage/limits";
import { SNAPSHOT_BYTES } from "../../storage/snapshots";
import type { Storage } from "../../storage/storage";
import { server, settle, TestStorage } from "../../storage/testing/harness";
import { STRESS_ICONS } from "../inbox/stress/icons";
import { snapshotStore } from "./hooks";
import { PERIODS, usageQuery } from "./periods";
import type { UsagePage } from "./usage-page";
import { NOW, overview, row } from "./__fixtures__/usage";

// A valid 32px PNG near the wire's 16KiB ceiling, including a legal text chunk.
function largeIcon(): string {
  const prefix = "data:image/png;base64,";
  const png = Buffer.from(STRESS_ICONS.p0!.data_url.slice(prefix.length), "base64");
  const bytes = Math.floor((16_384 - prefix.length) / 4) * 3;
  const text = Buffer.from(`Note\0${"x".repeat(bytes - png.length - 17)}`);
  const chunk = Buffer.alloc(text.length + 12);
  chunk.writeUInt32BE(text.length, 0);
  chunk.write("tEXt", 4);
  text.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, chunk.length - 4)), chunk.length - 4);
  return (
    prefix + Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]).toString("base64")
  );
}

let harness: TestStorage;
let storage: Storage;
let ns: NamespaceHandle;
beforeEach(async () => {
  harness = new TestStorage();
  storage = await harness.open();
  ns = await storage.bindServer(server("machine", "server"));
});
afterEach(async () => {
  await storage.close();
  harness.dispose();
});

function snapshots() {
  const data = {
    snapshots: {
      get: <T>(_machine: string, key: string) => storage.snapshots.get<T>(ns, key),
      put: (_machine: string, key: string, value: unknown) => storage.snapshots.put(ns, key, value),
    },
  } as unknown as AppData;
  return snapshotStore(data, [{ machineId: "machine" } as ServerEntry]);
}

function page(count: number): UsagePage {
  const data_url = largeIcon();
  const projects = Array.from({ length: count }, (_, index) => ({
    key: JSON.stringify(["remote", `project-${index}`]),
    name: `Project ${index}`,
    repository_key: `example.com/team/project-${index}`,
    icon: {
      source_hash: Math.max(1, index).toString(16).padStart(64, "0"),
      data_url,
    } satisfies UsageProjectIcon,
  }));
  return {
    overview: overview(),
    series: [],
    fleetRows: [],
    projects,
    rows: projects.map((project) => row(project.key, "Project · remote", 1)),
    query: usageQuery(PERIODS[1]!, NOW, null),
  };
}

it("saves all project names under the store limit while deduplicating and bounding icons", async () => {
  const source = page(65);
  snapshots().write("machine", "projects", source);
  await settle();
  storage = await harness.reopen(storage);
  const saved = await snapshots().read("projects");
  expect(saved?.value.projects.map(({ name, repository_key }) => [name, repository_key])).toEqual(
    source.projects.map(({ name, repository_key }) => [name, repository_key]),
  );
  expect(saved?.value.rows).toEqual(source.rows);
  expect(saved?.value.projects[0]?.icon).toEqual(source.projects[0]!.icon);
  expect(saved?.value.projects[1]?.icon).toEqual(source.projects[1]!.icon);
  expect(saved?.value.projects.at(-1)?.icon).toBeNull();
  expect(source.projects.at(-1)?.icon).not.toBeNull();
});

it("keeps raw usage offline when project names alone overflow the snapshot", async () => {
  const original = page(250);
  const source = {
    ...original,
    projects: original.projects.map((project) => ({
      ...project,
      name: "p".repeat(256),
      icon: null,
    })),
  };
  const { projects: _projects, ...plain } = source;
  expect(utf8Length(JSON.stringify(plain))).toBeLessThanOrEqual(SNAPSHOT_BYTES);
  expect(utf8Length(JSON.stringify(source))).toBeGreaterThan(SNAPSHOT_BYTES);
  snapshots().write("machine", "projects", source);
  await settle();
  storage = await harness.reopen(storage);
  const saved = await snapshots().read("projects");
  expect(saved?.value.rows).toEqual(source.rows);
  expect(saved?.value.projects).toEqual([]);
});

it("restores older snapshots without metadata and with inline thumbnails", async () => {
  const source = page(1);
  const { projects: _projects, ...beforeMetadata } = source;
  await storage.snapshots.put(ns, "old", beforeMetadata);
  expect((await snapshots().read("old"))?.value.projects).toEqual([]);
  await storage.snapshots.put(ns, "inline", source);
  expect((await snapshots().read("inline"))?.value.projects[0]?.icon).toEqual(
    source.projects[0]!.icon,
  );
});
