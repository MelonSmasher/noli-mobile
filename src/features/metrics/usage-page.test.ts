import type { GatewayRequest, UsageProject } from "@melonsmasher/noli-contracts";

import { ClientError } from "../../../modules/noli-runtime";
import type { GatewayRead } from "./gateway-read";
import { usageQuery, PERIODS } from "./periods";
import {
  UsagePageLoader,
  type RecentState,
  type UsagePage,
  type UsagePageHost,
  type UsagePageState,
} from "./usage-page";
import { CLAUDE_QUOTA_CASES, NOW, overview, point, rateLimit, row } from "./__fixtures__/usage";

const uiError = (code: string, message = code) =>
  new ClientError({ class: "unavailable", code, message }, "{}");

type Answer = (request: GatewayRequest) => Promise<unknown>;

function harness(answer: Answer, snapshot: { value: UsagePage; savedMs: number } | null = null) {
  const states: UsagePageState[] = [];
  const recents: RecentState[] = [];
  const sent: { machineId: string; request: GatewayRead }[] = [];
  const written: string[] = [];
  const host: UsagePageHost = {
    read: ((machineId: string, request: GatewayRead) => {
      sent.push({ machineId, request });
      return answer(request);
    }) as UsagePageHost["read"],
    readSnapshot: async () => snapshot,
    writeSnapshot: (machineId, key, page) => {
      written.push(`${machineId}/${key}`);
      snapshot = { value: page, savedMs: NOW };
    },
    publish: (state) => states.push(state),
    publishRecent: (state) => recents.push(state),
  };
  return { loader: new UsagePageLoader(host), states, recents, sent, written };
}

const query = usageQuery(PERIODS[1]!, NOW, null);
const selection = (machineId: string | null, key = "usage:week:fleet:model") => ({
  key,
  machineId,
  query,
  bucket: "day" as const,
  dimension: "model" as const,
});

const answers: Answer = async (request) => {
  switch (request.op) {
    case "usage.overview":
      return overview();
    case "usage.series":
      return [point(NOW - 86_400_000, 4)];
    case "usage.breakdown":
      return request.by === "machine" ? [row("srv-a", "Workstation", 4)] : [row("m", "Opus", 4)];
    default:
      throw new Error(`unexpected ${request.op}`);
  }
};

it("loads every part from the connected machine and saves a snapshot", async () => {
  const { loader, sent, written } = harness(answers);
  await loader.load(selection("mach-1"));
  expect(sent.map(({ request }) => request.op).sort()).toEqual([
    "usage.breakdown",
    "usage.breakdown",
    "usage.overview",
    "usage.series",
  ]);
  const fleet = sent.find(
    ({ request }) => request.op === "usage.breakdown" && request.by === "machine",
  )!;
  expect(fleet.request).toMatchObject({ query: { machines: { scope: "fleet" } }, limit: 10_000 });
  expect(loader.state).toMatchObject({
    source: "live",
    loading: false,
    failed: {},
    unavailable: false,
  });
  expect(loader.state.rows).toHaveLength(1);
  expect(written).toEqual(["mach-1/usage:week:fleet:model"]);
});

it("a failed part shows its own error while the others render", async () => {
  const { loader, written } = harness(async (request) => {
    if (request.op === "usage.breakdown" && request.by === "model")
      throw uiError("gateway.failed", "Breakdown failed");
    return answers(request);
  });
  await loader.load(selection("mach-1"));
  expect(loader.state.failed).toEqual({ rows: "Breakdown failed" });
  expect(loader.state.overview).not.toBeNull();
  expect(loader.state.series).toHaveLength(1);
  expect(loader.state.rows).toEqual([]);
  // An incomplete page is never saved as last known.
  expect(written).toEqual([]);
});

it("reports a server without a usage ledger as unavailable, not as an error", async () => {
  const { loader } = harness(async () => {
    throw uiError("gateway.unavailable");
  });
  await loader.load(selection("mach-1"));
  expect(loader.state.unavailable).toBe(true);
  expect(loader.state.failed).toEqual({});
});

it("drops answers for a superseded selection", async () => {
  const slow = Promise.withResolvers<unknown>();
  let first = true;
  const { loader } = harness(async (request) => {
    if (first && request.op === "usage.overview") {
      first = false;
      return slow.promise;
    }
    return answers(request);
  });
  const stale = loader.load(selection("mach-1", "a"));
  await loader.load(selection("mach-1", "b"));
  slow.resolve(overview({ quota: [] }));
  await stale;
  expect(loader.state.key).toBe("b");
  expect(loader.state.overview?.quota).toHaveLength(1);
});

it("offline shows the last known page with its date, or nothing — never zero", async () => {
  const page: UsagePage = {
    overview: overview(),
    series: [],
    rows: [],
    fleetRows: [],
    projects: [],
    query,
  };
  const { loader, sent } = harness(answers, { value: page, savedMs: NOW - 60_000 });
  await loader.load(selection(null));
  expect(sent).toEqual([]);
  expect(loader.state).toMatchObject({ source: "snapshot", savedMs: NOW - 60_000 });
  expect(loader.state.overview?.totals.requests).toBe(40);

  const empty = harness(answers);
  await empty.loader.load(selection(null));
  expect(empty.loader.state).toMatchObject({ source: "none", overview: null, loading: false });
});

it.each(["remembered", "saved"])(
  "replaces %s Claude quota snapshots instead of retaining removed limits",
  async (source) => {
    const oldAccount = {
      ...CLAUDE_QUOTA_CASES.UnverifiedUltra![0]!,
      rate_limit: rateLimit({ status: "rejected" }),
      credits: [
        {
          label: "Extra usage",
          balance: 10,
          unit: "USD",
          stale: false,
          observed_ms: NOW - 120_000,
        },
      ],
    };
    let reported = overview({ quota: [oldAccount] });
    const page: UsagePage = {
      overview: reported,
      series: [],
      rows: [],
      fleetRows: [],
      projects: [],
      query,
    };
    const { loader } = harness(
      async (request) => (request.op === "usage.overview" ? reported : answers(request)),
      { value: page, savedMs: NOW - 60_000 },
    );
    await loader.load(selection(source === "saved" ? null : "mach-1"));
    expect(loader.state.overview?.quota[0]?.windows.map((window) => window.label)).toEqual([
      "5-hour",
      "Weekly",
    ]);
    reported = overview({
      quota: [{ ...CLAUDE_QUOTA_CASES.VerifiedUltra![0]!, rate_limit: null, credits: [] }],
    });
    await loader.load(selection("mach-1"), true);
    expect(loader.state.source).toBe("live");
    expect(loader.state.overview?.quota).toEqual(reported.quota);
    expect(loader.state.overview?.quota[0]?.windows.map((window) => window.label)).toEqual([
      "Weekly",
    ]);
    expect(loader.state.overview?.quota[0]?.rate_limit).toBeNull();
    expect(loader.state.overview?.quota[0]?.credits).toEqual([]);
    await loader.load(selection(null));
    expect(loader.state.source).toBe("snapshot");
    expect(loader.state.overview?.quota).toEqual(reported.quota);
    expect(oldAccount.windows.map((window) => window.label)).toEqual(["5-hour", "Weekly"]);
  },
);

describe("historical project metadata", () => {
  const projectSelection = {
    ...selection("mach-1", "usage:week:fleet:project"),
    dimension: "project" as const,
  };
  const projectRows = Array.from({ length: 65 }, (_, index) =>
    row(JSON.stringify(["remote", `p${index}`]), "Project · remote", index + 1),
  );
  const metadata = (key: string): UsageProject => ({
    key,
    name: `Project ${JSON.parse(key)[1]}`,
    repository_key: null,
    icon: null,
  });

  it("resolves every project in bounded batches and retains names for offline use", async () => {
    const { loader, sent } = harness(async (request) => {
      if (request.op === "usage.breakdown" && request.by === "project")
        return [...projectRows, row("unassigned", "No project", 1)];
      if (request.op === "usage.projects") return request.keys.map(metadata);
      return answers(request);
    });
    await loader.load(projectSelection);
    expect(
      sent
        .filter(({ request }) => request.op === "usage.projects")
        .map(({ request }) => (request.op === "usage.projects" ? request.keys.length : 0)),
    ).toEqual([64, 1]);
    expect(loader.state.projects.map((project) => project.key)).toEqual(
      projectRows.map((row) => row.key),
    );
    await loader.load({ ...projectSelection, machineId: null });
    expect(loader.state.source).toBe("snapshot");
    expect(loader.state.projects.at(-1)?.name).toBe("Project p64");
  });

  it("drops stale metadata and stops remaining batches after switching dimensions", async () => {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<UsageProject[]>();
    const { loader, sent } = harness(async (request) => {
      if (request.op === "usage.breakdown" && request.by === "project") return projectRows;
      if (request.op === "usage.projects") {
        started.resolve();
        return pending.promise;
      }
      return answers(request);
    });
    const old = loader.load(projectSelection);
    await started.promise;
    await loader.load(selection("mach-1"));
    pending.resolve(projectRows.slice(0, 64).map((row) => metadata(row.key)));
    await old;
    expect(loader.state.rows[0]!.label).toBe("Opus");
    expect(loader.state.projects).toEqual([]);
    expect(sent.filter(({ request }) => request.op === "usage.projects")).toHaveLength(1);
  });

  it("keeps usage available offline even when optional metadata fails", async () => {
    const { loader } = harness(async (request) => {
      if (request.op === "usage.breakdown" && request.by === "project") return projectRows;
      if (request.op === "usage.projects")
        throw uiError("gateway.unavailable", "Metadata unavailable");
      return answers(request);
    });
    await loader.load(projectSelection);
    expect(loader.state.overview?.totals.requests).toBe(40);
    expect(loader.state.rows).toEqual(projectRows);
    expect(loader.state.unavailable).toBe(false);
    expect(loader.state.failed.projects).toContain("Metadata unavailable");
    await loader.load({ ...projectSelection, machineId: null });
    expect(loader.state.source).toBe("snapshot");
    expect(loader.state.overview?.totals.requests).toBe(40);
    expect(loader.state.rows).toEqual(projectRows);
  });

  it("keeps old-server usage cacheable without an unsupported metadata warning", async () => {
    const { loader } = harness(async (request) => {
      if (request.op === "usage.breakdown" && request.by === "project") return projectRows;
      if (request.op === "usage.projects") throw uiError("feature.unsupported");
      return answers(request);
    });
    await loader.load(projectSelection);
    expect(loader.state.failed).toEqual({});
    expect(loader.state.unavailable).toBe(false);
    await loader.load({ ...projectSelection, machineId: null });
    expect(loader.state.source).toBe("snapshot");
    expect(loader.state.rows).toEqual(projectRows);
  });
});

describe("recent requests", () => {
  it("asks for the latest 30 requests of the answered query", async () => {
    const { loader, sent } = harness(async (request) =>
      request.op === "usage.requests" ? { rows: [] } : answers(request),
    );
    await loader.load(selection("mach-1"));
    await loader.loadRecent();
    expect(sent.at(-1)!.request).toEqual({ op: "usage.requests", query, before: null, limit: 30 });
  });

  it("an expired usage detail shows an empty page, not an error", async () => {
    const { loader } = harness(async (request) => {
      if (request.op === "usage.requests") throw uiError("gateway.usage_detail_expired");
      return answers(request);
    });
    await loader.load(selection("mach-1"));
    await loader.loadRecent();
    expect(loader.recent).toEqual({ page: { rows: [] }, loading: false, error: "" });
  });

  it("other failures show their message", async () => {
    const { loader } = harness(async (request) => {
      if (request.op === "usage.requests") throw uiError("gateway.failed", "Ledger busy");
      return answers(request);
    });
    await loader.load(selection("mach-1"));
    await loader.loadRecent();
    expect(loader.recent).toEqual({ page: null, loading: false, error: "Ledger busy" });
  });
});

describe("recent requests across page refreshes", () => {
  it("an open section refetches with every page refresh", async () => {
    let requests = 0;
    const { loader } = harness(async (request) => {
      if (request.op === "usage.requests") {
        requests++;
        return { rows: Array.from({ length: requests }, () => ({ at_ms: NOW })) };
      }
      return answers(request);
    });
    await loader.load(selection("mach-1"));
    loader.setRecentOpen(true);
    await Promise.resolve();
    await new Promise(setImmediate);
    expect(loader.recent.page?.rows).toHaveLength(1);
    await loader.load(selection("mach-1"), true);
    await new Promise(setImmediate);
    expect(requests).toBe(2);
    expect(loader.recent.page?.rows).toHaveLength(2);
  });

  it("a refresh that overtakes a recent read never leaves it loading", async () => {
    const pending: PromiseWithResolvers<unknown>[] = [];
    const { loader } = harness(async (request) => {
      if (request.op === "usage.requests") {
        const reply = Promise.withResolvers<unknown>();
        pending.push(reply);
        return reply.promise;
      }
      return answers(request);
    });
    await loader.load(selection("mach-1"));
    loader.setRecentOpen(true);
    expect(loader.recent.loading).toBe(true);
    const refresh = loader.load(selection("mach-1"), true);
    // The overtaken read lands after the refresh began: it is dropped.
    pending[0]!.resolve({ rows: [{ at_ms: 1 }] });
    await refresh;
    expect(pending).toHaveLength(2);
    pending[1]!.resolve({ rows: [{ at_ms: 2 }, { at_ms: 3 }] });
    await new Promise(setImmediate);
    expect(loader.recent).toEqual({
      page: { rows: [{ at_ms: 2 }, { at_ms: 3 }] },
      loading: false,
      error: "",
    });
  });

  it("a closed section is not refetched", async () => {
    const { loader, sent } = harness(answers);
    await loader.load(selection("mach-1"));
    await loader.load(selection("mach-1"), true);
    expect(sent.some(({ request }) => request.op === "usage.requests")).toBe(false);
  });
});
