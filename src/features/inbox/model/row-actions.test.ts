import { NOW, thread } from "../__fixtures__/threads";
import { homeConnection, serverStatus } from "./connection";
import { rowMenu, rowSwipes } from "./row-actions";

const row = (overrides: Partial<Parameters<typeof rowMenu>[0]> = {}) => ({
  thread: thread("t1"),
  machineLabel: "Workstation",
  online: true,
  shelf: "active" as const,
  pending: false,
  ...overrides,
});

describe("row actions", () => {
  it("swipes Settle, Snooze, Archive on Active with Settle as the full swipe", () => {
    expect(rowSwipes(row()).map((swipe) => swipe.id)).toEqual(["settle", "snooze", "archive"]);
    expect(rowSwipes(row({ shelf: "snoozed" })).map((swipe) => swipe.id)).toEqual([
      "unsnooze",
      "archive",
    ]);
    expect(rowSwipes(row({ shelf: "settled" })).map((swipe) => swipe.id)).toEqual([
      "unsettle",
      "archive",
    ]);
  });

  it("offers no swipe on an offline machine or a row still changing", () => {
    expect(rowSwipes(row({ online: false }))).toEqual([]);
    expect(rowSwipes(row({ pending: true }))).toEqual([]);
  });

  it("names the machine on delete and disables everything offline with the reason", () => {
    const menu = rowMenu(row());
    expect(menu.find((item) => item.id === "delete")).toMatchObject({
      destructive: true,
      subtitle: "On Workstation",
    });
    const offline = rowMenu(row({ online: false }));
    expect(
      offline.every((item) => item.disabled && item.subtitle === "Workstation is offline"),
    ).toBe(true);
  });

  it("adds proposal answers, a requested finish, mark read and resolve attention only when they apply", () => {
    const plain = rowMenu(row()).map((item) => item.id);
    expect(plain).not.toContain("approveOpen");
    expect(plain).not.toContain("markRead");
    const busy = rowMenu(
      row({
        thread: thread("t1", {
          unread: true,
          needs_attention: true,
          pending_thread_open: {
            request_id: "r",
            title: "Split",
            problem: "p",
            requested_ms: NOW,
            binding_id: "b",
            generation: 1,
            session_id: "s",
          },
          pending_finish: {
            action: "archive",
            request_id: "f",
            requested_ms: NOW,
            binding_id: "b",
            generation: 1,
            session_id: "s",
          },
        }),
      }),
    );
    expect(busy.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        "approveOpen",
        "dismissOpen",
        "cancelFinish",
        "markRead",
        "resolveAttention",
      ]),
    );
    expect(busy.find((item) => item.id === "cancelFinish")?.subtitle).toBe(
      "Agent requested archive",
    );
  });
});

describe("home connection dot", () => {
  const server = (label: string, state: string, cachedAtMs: number | null = null) => ({
    label,
    status: serverStatus({ connection: { state }, cachedAtMs }),
  });

  it("is absent with nothing paired and Connected only when every machine is", () => {
    expect(homeConnection([])).toBeNull();
    expect(homeConnection([server("A", "connected"), server("B", "connected")])).toEqual({
      status: { kind: "connected" },
      detail: "All machines connected",
    });
  });

  it("ranks a failure over a reconnect over offline, naming the machines", () => {
    expect(
      homeConnection([server("A", "reconnecting"), server("B", "failed"), server("C", "offline")]),
    ).toEqual({ status: { kind: "connectionFailed" }, detail: "B: Connection failed" });
    expect(homeConnection([server("A", "reconnecting"), server("C", "offline")])?.status.kind).toBe(
      "reconnecting",
    );
    expect(
      homeConnection([
        server("A", "connected"),
        server("C", "offline", 5),
        server("D", "offline", 3),
      ]),
    ).toEqual({ status: { kind: "offline", lastUpdatedAt: 3 }, detail: "C, D: Offline" });
  });

  it("puts a revoked machine above a failed one", () => {
    expect(
      homeConnection([server("A", "failed"), { label: "B", status: { kind: "revoked" } }]),
    ).toEqual({ status: { kind: "revoked" }, detail: "B: Revoked" });
  });
});
