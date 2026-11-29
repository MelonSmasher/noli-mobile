import { clearCacheOutcome, LOST_PHONE } from "./outcomes";
import { ProtectedStorageUnavailable } from "./protected-storage";

jest.mock("../../../modules/noli-vault", () => ({ noliVault: jest.fn() }));

const CLEAN = { filesLeft: 0, refreshError: null };

describe("clearCacheOutcome", () => {
  it("says what was erased and that remote threads and pairings were not touched", () => {
    const kept = clearCacheOutcome({ result: { ok: true, report: CLEAN }, drafts: "keep" });
    expect(kept.tone).toBe("done");
    expect(kept.erased).toEqual([
      "Cached threads and their records of attachment files",
      "The attachment files themselves",
    ]);
    expect(kept.untouched).toEqual(
      expect.arrayContaining([
        "Threads, history and settings on your machines",
        "Paired machines and this phone's identity",
        "Unsent drafts on this phone",
      ]),
    );
    const deleted = clearCacheOutcome({ result: { ok: true, report: CLEAN }, drafts: "delete" });
    expect(deleted.erased[0]).toBe(
      "Cached threads and drafts, and their records of attachment files",
    );
    expect(deleted.untouched).not.toContain("Unsent drafts on this phone");
  });

  // A resolved clear does not prove the files went.
  it("does not claim attachment files were erased when some could not be deleted", () => {
    const outcome = clearCacheOutcome({
      result: { ok: true, report: { filesLeft: 2, refreshError: null } },
      drafts: "keep",
    });
    expect(outcome.tone).toBe("partial");
    expect(outcome.erased).not.toContain("The attachment files themselves");
    expect(outcome.failed).toEqual([
      "2 attachment files could not be deleted yet. Noli no longer uses them and deletes them the next time it starts.",
    ]);
    expect(outcome.next).toEqual(["Restart Noli to finish deleting the files."]);
  });

  // A failure after the commit is not "nothing removed".
  it("reports a failed reload after the commit as partial, with the cache cleared", () => {
    const outcome = clearCacheOutcome({
      result: { ok: true, report: { filesLeft: 0, refreshError: new Error("reload") } },
      drafts: "delete",
    });
    expect(outcome.tone).toBe("partial");
    expect(outcome.erased).toContain(
      "Cached threads and drafts, and their records of attachment files",
    );
    expect(outcome.untouched).not.toContain("Everything cached on this phone");
    expect(outcome.failed).toEqual([
      "Open threads did not reload after clearing; they may still show cached content.",
    ]);
  });

  it("claims nothing was removed only when the clear did not commit", () => {
    const failed = clearCacheOutcome({
      result: { ok: false, error: new Error("disk") },
      drafts: "delete",
    });
    expect(failed.tone).toBe("failed");
    expect(failed.erased).toEqual([]);
    expect(failed.untouched).toContain("Everything cached on this phone");
    expect(failed.failed).toEqual(["Clearing did not start, so nothing was removed."]);
  });

  it("tells a locked cache apart from another failure", () => {
    const locked = clearCacheOutcome({
      result: { ok: false, error: new ProtectedStorageUnavailable("locked") },
      drafts: "keep",
    });
    expect(locked.failed).toEqual(["The cache is locked until this phone is unlocked."]);
  });
});

describe("LOST_PHONE", () => {
  it("never claims a remote erase", () => {
    const text = [...LOST_PHONE.steps, LOST_PHONE.caveat].join(" ");
    expect(text).toContain("cannot erase a phone remotely");
    expect(text).not.toMatch(/\b(was|were|has been) (erased|wiped)\b/i);
    expect(text).toContain("noli-server mesh revoke");
  });
});
