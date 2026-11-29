import { pairing } from "./__fixtures__/fake-port";
import { countdown } from "./PairingPanel";
import { pairingOutcomes } from "./pairing";

const NONE: ReadonlySet<string> = new Set();

describe("pairingOutcomes", () => {
  it("keeps every terminal failure instead of dropping it", () => {
    expect(
      pairingOutcomes([pairing({ state: "expired" })], NONE).map((outcome) => outcome.kind),
    ).toEqual(["expired"]);
    expect(
      pairingOutcomes(
        [pairing({ state: "error", error: "pairing closed before completion" })],
        NONE,
      ),
    ).toEqual([
      expect.objectContaining({ kind: "failed", reason: "pairing closed before completion" }),
    ]);
  });

  it("tells this phone's cancel apart from a failure, and a completed pairing from both", () => {
    expect(pairingOutcomes([pairing({ state: "rejected" })], NONE)[0]?.kind).toBe("cancelled");
    expect(pairingOutcomes([pairing({ state: "complete" })], NONE)[0]?.kind).toBe("paired");
  });

  it("shows one entry per peer: the active pairing over an older ended one, else the newest", () => {
    const old = pairing({ request_id: "a".repeat(32), state: "expired", expires_ms: 1 });
    const retry = pairing({ request_id: "c".repeat(32), state: "pending", expires_ms: 2 });
    expect(pairingOutcomes([old, retry], NONE).map((outcome) => outcome.kind)).toEqual(["active"]);
    const newer = pairing({
      request_id: "d".repeat(32),
      state: "error",
      error: "x",
      expires_ms: 3,
    });
    expect(pairingOutcomes([old, newer], NONE).map((outcome) => outcome.kind)).toEqual(["failed"]);
  });

  it("drops a dismissed outcome but never an active pairing", () => {
    const ended = pairing({ state: "expired" });
    expect(pairingOutcomes([ended], new Set([ended.request_id]))).toEqual([]);
    const done = pairing({ state: "complete" });
    expect(pairingOutcomes([done], new Set([done.request_id]))).toEqual([]);
    const active = pairing({ state: "approved" });
    expect(pairingOutcomes([active], new Set([active.request_id]))).toHaveLength(1);
  });

  it("ignores pairings this controller-only phone didn't start", () => {
    expect(pairingOutcomes([pairing({ direction: "incoming" })], NONE)).toEqual([]);
  });
});

describe("countdown", () => {
  it("counts the 120 s window down in m:ss and ends at zero", () => {
    expect(countdown(120_000, 0)).toBe("2:00");
    expect(countdown(120_000, 1)).toBe("2:00");
    expect(countdown(120_000, 61_000)).toBe("0:59");
    expect(countdown(120_000, 119_001)).toBe("0:01");
    expect(countdown(120_000, 120_000)).toBeNull();
    expect(countdown(120_000, 500_000)).toBeNull();
  });
});
