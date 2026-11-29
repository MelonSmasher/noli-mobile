import type { Project, RepositoryIdentity, UsageProject } from "@melonsmasher/noli-contracts";

import { project } from "../inbox/__fixtures__/threads";
import { row, tok, usd } from "./__fixtures__/usage";
import { collapseProjectRows, type UsageCheckout } from "./usage-projects";

const repo = (key: string, remote: string, extra: Partial<RepositoryIdentity> = {}) => ({
  repository: { key, remote, host: "github.com", path: key, ...extra },
});

const checkout = (machineId: string, serverId: string, p: Project): UsageCheckout => ({
  machineId,
  serverId,
  machineLabel: `${machineId} label`,
  project: p,
});

const key = (serverId: string, projectId: string) => JSON.stringify([serverId, projectId]);

// Two machines with the same repository, cloned over SSH and HTTPS.
const laptop = checkout(
  "m-laptop",
  "srv-laptop",
  project("p1", "noli", repo("github.com/acme/noli", "git@github.com:acme/noli.git")),
);
const desk = checkout(
  "m-desk",
  "srv-desk",
  project("p9", "noli-desk", repo("github.com/acme/noli", "https://github.com/acme/noli")),
);

describe("collapseProjectRows", () => {
  it("collapses one repository across machines and sums its counts", () => {
    const rows = [row(key("srv-laptop", "p1"), "p1", 3), row(key("srv-desk", "p9"), "p9", 7)];

    const [only, ...rest] = collapseProjectRows(rows, [laptop, desk]);

    expect(rest).toEqual([]);
    expect(only!.key).toBe("repository:github.com/acme/noli");
    expect(only!.label).toBe("noli");
    expect(only!.totals.requests).toBe(10);
    expect(only!.totals.input).toEqual(tok(10_000));
    expect(only!.totals.api_charges_usd.usd).toBeCloseTo(0.1);
    expect(only!.totals.api_charges_usd.quality).toBe("reported");
    expect(only!.totals.subscription_value_usd.usd).toBeCloseTo(0.2);
    expect(only!.totals.latency_p50_ms).toBeNull();
  });

  it("spans available intervals, preferring day resolution", () => {
    const rows = [
      row(key("srv-laptop", "p1"), "p1", 1, {
        interval: { resolution: "hour", start_ms: 10, end_ms: 20 },
      }),
      row(key("srv-desk", "p9"), "p9", 1, { interval: null }),
      row(key("srv-laptop", "p1"), "p1", 1, {
        interval: { resolution: "day", start_ms: 5, end_ms: 15 },
      }),
    ];

    const interval = collapseProjectRows(rows, [laptop, desk])[0]!.totals.interval;

    expect(interval).toEqual({ resolution: "day", start_ms: 5, end_ms: 20 });
  });

  it("groups by stable forge id even when repository keys differ", () => {
    const stable = { origin: "gh", forge: "github" as const };
    const id = { provider: "github" as const, repository_id: "42", node_id: "n" };
    const a = checkout(
      "m-a",
      "srv-a",
      project("pa", "old", repo("github.com/acme/old", "x", { ...stable, stable: id })),
    );
    const b = checkout(
      "m-b",
      "srv-b",
      project("pb", "new", repo("github.com/acme/new", "y", { ...stable, stable: id })),
    );
    const out = collapseProjectRows(
      [row(key("srv-a", "pa"), "pa", 1), row(key("srv-b", "pb"), "pb", 2)],
      [a, b],
    );

    expect(out.map((r) => [r.label, r.totals.requests])).toEqual([["old", 3]]);
  });

  it("keeps no-remote checkouts, unknown and unassigned rows apart and unchanged", () => {
    const localA = checkout("m-a", "srv-a", project("pl", "scratch"));
    const localB = checkout("m-b", "srv-b", project("pl", "scratch"));
    const unknown = row(key("srv-a", "gone"), "gone", 4);
    const unassigned = row("unassigned", "No project", 5);
    const malformed = row("[1,2]", "odd", 6);
    const rows = [
      row(key("srv-a", "pl"), "pl", 1),
      unknown,
      row(key("srv-b", "pl"), "pl", 2),
      unassigned,
      malformed,
    ];

    const out = collapseProjectRows(rows, [localA, localB]);

    expect(out.map((r) => [r.label, r.totals.requests])).toEqual([
      ["scratch · m-a label", 1],
      ["gone", 4],
      ["scratch · m-b label", 2],
      ["No project", 5],
      ["odd", 6],
    ]);
    expect(out[1]).toBe(unknown);
    expect(out[3]).toBe(unassigned);
  });

  it("disambiguates distinct repositories sharing a name by repository key", () => {
    const a = checkout("m-a", "srv-a", project("p1", "api", repo("github.com/a/api", "r")));
    const b = checkout("m-b", "srv-b", project("p2", "api", repo("github.com/b/api", "r")));
    const out = collapseProjectRows(
      [row(key("srv-a", "p1"), "p1", 1), row(key("srv-b", "p2"), "p2", 1)],
      [a, b],
    );

    expect(out.map((r) => r.label)).toEqual(["api · github.com/a/api", "api · github.com/b/api"]);
  });

  it("disambiguates only among groups that are shown", () => {
    const a = checkout("m-a", "srv-a", project("p1", "api", repo("github.com/a/api", "r")));
    const b = checkout("m-b", "srv-b", project("p2", "api", repo("github.com/b/api", "r")));
    const out = collapseProjectRows([row(key("srv-b", "p2"), "p2", 1)], [a, b]);

    expect(out.map((r) => [r.key, r.label])).toEqual([["repository:github.com/b/api", "api"]]);
  });

  it("totals a filtered subset from its own rows only", () => {
    const out = collapseProjectRows([row(key("srv-desk", "p9"), "p9", 7)], [laptop, desk]);

    expect(out).toHaveLength(1);
    expect(out[0]!.label).toBe("noli");
    expect(out[0]!.totals.requests).toBe(7);
  });

  it("joins historical unpaired origins with paired checkouts by upstream identity", () => {
    const remote: UsageProject = {
      key: key("srv-build-host", "foreign-noli"),
      name: "noli",
      repository_key: "github.com/acme/noli",
      icon: null,
    };
    const panoptes: UsageProject = {
      key: key("srv-workspace", "panoptes"),
      name: "panoptes",
      repository_key: "github.com/acme/panoptes",
      icon: null,
    };
    const rows = [
      row(remote.key, "Project · build-host", 7),
      row(key("srv-laptop", "p1"), "noli", 3),
      row(panoptes.key, "Project · dev-workspace", 12),
    ];
    const grouped = collapseProjectRows(rows, [laptop], [remote, panoptes]);
    expect(grouped.map((value) => [value.label, value.totals.requests])).toEqual([
      ["noli", 10],
      ["panoptes", 12],
    ]);
    expect(grouped[0]!.totals.input).toEqual(tok(10_000));
    expect(grouped[0]!.totals.api_charges_usd.usd).toBeCloseTo(0.1);
    expect(collapseProjectRows([rows[0]!], [laptop], [remote, panoptes])[0]!.totals.requests).toBe(
      7,
    );
  });

  it("keeps identical ids and names separate without shared remote evidence", () => {
    const metadata: UsageProject[] = [
      { key: key("srv-a", "same"), name: "scratch", repository_key: null, icon: null },
      { key: key("srv-b", "same"), name: "scratch", repository_key: null, icon: null },
      {
        key: key("srv-c", "same"),
        name: "scratch",
        repository_key: "github.com/team/scratch",
        icon: null,
      },
    ];
    const rows = metadata.map((value, index) =>
      row(value.key, `Project · machine ${index}`, index + 1),
    );
    const grouped = collapseProjectRows(rows, [], metadata);
    expect(grouped.map((value) => value.totals.requests)).toEqual([1, 2, 3]);
    expect(new Set(grouped.map((value) => value.key)).size).toBe(3);
  });

  it("retains paired no-remote checkout icons and machine identity when metadata arrives", () => {
    const first = checkout("m-a", "srv-a", project("same", "scratch"));
    const second = checkout("m-b", "srv-b", project("same", "scratch"));
    const rows = [row(key("srv-a", "same"), "scratch", 3), row(key("srv-b", "same"), "scratch", 7)];
    const before = collapseProjectRows(rows, [first, second]);
    const after = collapseProjectRows(
      rows,
      [first, second],
      rows.map((value) => ({
        key: value.key,
        name: "scratch",
        repository_key: null,
        icon: null,
      })),
    );
    expect(after.map(({ key, label, checkout }) => [key, label, checkout])).toEqual(
      before.map(({ key, label, checkout }) => [key, label, checkout]),
    );
    expect(after.map(({ checkout }) => checkout)).toEqual([first, second]);
    expect(after.map(({ totals }) => totals.requests)).toEqual([3, 7]);
  });

  it("does not preserve a paired checkout's old upstream after authoritative metadata removes it", () => {
    const rows = [row(key("srv-laptop", "p1"), "noli", 3), row(key("srv-desk", "p9"), "noli", 7)];
    const grouped = collapseProjectRows(
      rows,
      [laptop, desk],
      [{ key: rows[0]!.key, name: "scratch", repository_key: null, icon: null }],
    );
    expect(grouped.map((value) => [value.label, value.totals.requests])).toEqual([
      ["scratch", 3],
      ["noli", 7],
    ]);
  });

  it("keeps unknown money partial rather than free", () => {
    const rows = [
      row(key("srv-laptop", "p1"), "p1", 3),
      row(key("srv-desk", "p9"), "p9", 2, { api_charges_usd: usd(null, "unknown", "unknown") }),
    ];

    const charges = collapseProjectRows(rows, [laptop, desk])[0]!.totals.api_charges_usd;

    expect(charges.usd).toBeCloseTo(0.03);
    expect(charges.quality).toBe("partial");
    expect(charges.completeness).toBe("unknown");
  });

  it("does not mutate its input", () => {
    const rows = [row(key("srv-laptop", "p1"), "p1", 3), row(key("srv-desk", "p9"), "p9", 7)];
    const before = structuredClone(rows);

    collapseProjectRows(rows, [laptop, desk]);

    expect(rows).toEqual(before);
  });
});
