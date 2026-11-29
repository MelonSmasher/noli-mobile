import { jobFixture } from "./__fixtures__/agents";
import {
  afterOutcome,
  CLEANUP_TIMEOUT_MS,
  jobRows,
  reconcile,
  type JobCancel,
  type WorkObservation,
} from "./jobs";

const cancelling: JobCancel = { phase: "cancelling", label: "build", startedMs: 0 };
const confirming: JobCancel = { phase: "confirming", label: "build", sinceMs: 1_000 };
const REPORT = {};
const work = (over: Partial<WorkObservation> = {}): WorkObservation => ({
  live: true,
  jobIds: new Set(["j1"]),
  report: REPORT,
  nowMs: 2_000,
  ...over,
});

describe("afterOutcome", () => {
  it("waits for cleanup after an accepted cancel, and never calls it Cancelled yet", () => {
    expect(
      afterOutcome(
        cancelling,
        { state: "succeeded", result: { command: "jobs.cancel", result: { cancelled: true } } },
        work({ nowMs: 5 }),
      ),
    ).toEqual({ phase: "confirming", label: "build", sinceMs: 5 });
    // A pruned result: it ran; the work list decides.
    expect(afterOutcome(cancelling, { state: "succeeded", result: null }, work()).phase).toBe(
      "confirming",
    );
  });

  it("refuses on a failure or a not-cancelled answer, and is uncertain without an answer", () => {
    expect(
      afterOutcome(cancelling, { state: "failed", error: { message: "nope" } }, work()),
    ).toEqual({
      phase: "refused",
      label: "build",
      message: "nope",
    });
    expect(
      afterOutcome(
        cancelling,
        { state: "succeeded", result: { command: "jobs.cancel", result: { cancelled: false } } },
        work(),
      ).phase,
    ).toBe("refused");
    expect(afterOutcome(cancelling, { state: "unresolved" }, work()).phase).toBe("uncertain");
  });

  it("only moves a cancel that is still in flight", () => {
    expect(afterOutcome(confirming, { state: "unresolved" }, work())).toBe(confirming);
  });
});

describe("reconcile", () => {
  it("is Cancelled only once a live work list stops listing the job", () => {
    expect(reconcile(confirming, "j1", work())).toBe(confirming);
    expect(reconcile(confirming, "j1", work({ jobIds: new Set() }))).toEqual({
      phase: "cancelled",
      label: "build",
    });
    // No work report at all is not a drop.
    expect(reconcile(confirming, "j1", work({ jobIds: null }))).toBe(confirming);
  });

  it("turns uncertain when the connection drops or cleanup takes too long", () => {
    expect(reconcile(confirming, "j1", work({ live: false, jobIds: new Set() }))?.phase).toBe(
      "uncertain",
    );
    expect(reconcile(confirming, "j1", work({ nowMs: 1_000 + CLEANUP_TIMEOUT_MS - 1 }))).toBe(
      confirming,
    );
    expect(reconcile(confirming, "j1", work({ nowMs: 1_000 + CLEANUP_TIMEOUT_MS }))?.phase).toBe(
      "uncertain",
    );
  });

  it("settles an uncertain cancel from the next live snapshot only, never claiming Cancelled", () => {
    const uncertain: JobCancel = {
      phase: "uncertain",
      label: "build",
      message: "dropped",
      seen: REPORT,
    };
    const later = {};
    expect(
      reconcile(uncertain, "j1", work({ live: false, jobIds: new Set(), report: later })),
    ).toBe(uncertain);
    expect(reconcile(uncertain, "j1", work({ jobIds: null, report: later }))).toBe(uncertain);
    // The report it became uncertain under, live again after a reconnect, settles nothing.
    expect(reconcile(uncertain, "j1", work())).toBe(uncertain);
    expect(reconcile(uncertain, "j1", work({ jobIds: new Set() }))).toBe(uncertain);
    expect(reconcile(uncertain, "j1", work({ jobIds: new Set(), report: later }))).toEqual({
      phase: "ended",
      label: "build",
    });
    // Still running in a newer report: the cancel is forgotten and Cancel is offered again.
    expect(reconcile(uncertain, "j1", work({ report: later }))).toBeNull();
  });
});

describe("jobRows", () => {
  it("lists live jobs as running, shows each cancel's state once, and keeps finished outcomes", () => {
    const rows = jobRows(
      [jobFixture("j1", "build"), jobFixture("j2", " "), jobFixture("j3", "lint")],
      new Map<string, JobCancel>([
        ["j1", confirming],
        ["j3", { phase: "refused", label: "lint", message: "already done" }],
        ["gone", { phase: "cancelled", label: "tests" }],
      ]),
    );
    expect(rows.map((row) => [row.id, row.kind, row.text, row.cancellable])).toEqual([
      ["j1", "running", "Cancelling build", false],
      ["j2", "running", "Running bash job", true],
      ["j3", "running", "Running lint", true],
      ["gone", "stopped", "Cancelled tests", false],
    ]);
  });
});
