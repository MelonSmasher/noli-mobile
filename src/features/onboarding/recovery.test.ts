import { fakePort, SERVER_A, SERVER_B } from "./__fixtures__/fake-port";
import { forgetMachine, resetPhone } from "./recovery";

const STUDIO = { instanceId: SERVER_A, name: "studio" };
const PAIRED = {
  enabled: true,
  state: "online" as const,
  servers: [
    { instance_id: SERVER_A, peer_id: "n1", name: "studio" },
    { instance_id: SERVER_B, peer_id: "n2", name: "laptop" },
  ],
};
const UNPAIRED_STUDIO = { ...PAIRED, servers: [PAIRED.servers[1]!] };
const NEW_IDENTITY = { enabled: false, state: "disabled" as const, instance_id: "9".repeat(64) };

describe("forgetMachine", () => {
  it("removes the pin, then the server's data, and never claims a revoke", async () => {
    const fake = fakePort(PAIRED);
    const outcome = await forgetMachine(fake.port, fake.data, STUDIO);
    expect(fake.calls).toEqual([`forget ${SERVER_A}`, `data.forgetServer ${SERVER_A}`]);
    expect(outcome.tone).toBe("ok");
    expect(outcome.title).toBe("Forgot studio");
    expect(outcome.erased).toEqual([
      "This phone's pairing with studio",
      "Cached threads and drafts from studio on this phone",
    ]);
    expect(outcome.kept).toEqual([
      "studio's grant for this phone, until you revoke it there",
      "Threads on studio",
    ]);
    expect(outcome.next.join(" ")).toMatch(/revoke it on studio/);
    expect(outcome.problems).toEqual([]);
  });

  it("keeps the cache when the failed forget left the pin in place", async () => {
    const fake = fakePort(PAIRED);
    fake.failNext("forget", "storage", "save failed");
    const outcome = await forgetMachine(fake.port, fake.data, STUDIO);
    expect(fake.calls).toEqual([`forget ${SERVER_A}`]);
    expect(outcome.tone).toBe("bad");
    expect(outcome.erased).toEqual([]);
    expect(outcome.kept[0]).toBe("This phone's pairing with studio");
    expect(outcome.problems[0]?.raw).toBe("storage: save failed");
  });

  it("reports a forget the core committed before failing as done, and clears the data", async () => {
    // The pin was removed and saved, then a later step failed (core: a save
    // that committed before its sync failed is still reported).
    const fake = fakePort(PAIRED);
    fake.failNext("forget", "storage", "sync failed", { committed: UNPAIRED_STUDIO });
    const outcome = await forgetMachine(fake.port, fake.data, STUDIO);
    expect(fake.calls).toEqual([`forget ${SERVER_A}`, `data.forgetServer ${SERVER_A}`]);
    expect(outcome.title).toBe("Forgot studio");
    expect(outcome.erased).toContain("Cached threads and drafts from studio on this phone");
    expect(outcome.problems.map((problem) => problem.raw)).toEqual(["storage: sync failed"]);
  });

  it("treats an already-forgotten pin as forgotten and still clears the data", async () => {
    const fake = fakePort(UNPAIRED_STUDIO);
    fake.failNext("forget", "not_paired", "outgoing paired server not found");
    const outcome = await forgetMachine(fake.port, fake.data, STUDIO);
    expect(fake.calls).toEqual([`forget ${SERVER_A}`, `data.forgetServer ${SERVER_A}`]);
    expect(outcome.title).toBe("Forgot studio");
    expect(outcome.problems).toEqual([]);
  });

  it("reports a cache that couldn't be deleted separately from the forgotten pin", async () => {
    const fake = fakePort(PAIRED);
    fake.failNext("data.forgetServer", "storage", "disk full");
    const outcome = await forgetMachine(fake.port, fake.data, STUDIO);
    expect(outcome.tone).toBe("warn");
    expect(outcome.erased).toEqual(["This phone's pairing with studio"]);
    expect(outcome.next.join(" ")).toMatch(/Storage & cache/);
    expect(outcome.problems.map((problem) => problem.raw)).toEqual(["storage: disk full"]);
  });
});

describe("resetPhone", () => {
  it("resets, then clears every cache, and doesn't claim the Tailscale logout", async () => {
    const fake = fakePort(PAIRED);
    const outcome = await resetPhone(fake.port, fake.data);
    expect(fake.calls).toEqual(["reset", "data.clearCache"]);
    expect(outcome.tone).toBe("ok");
    expect(outcome.erased).toContain("This phone's Noli Mesh identity and keys");
    expect(outcome.erased).toContain("Cached threads and drafts on this phone");
    expect(outcome.kept).toContain("Threads on your machines");
    expect(outcome.next.join(" ")).toMatch(/isn't confirmed/);
    expect(outcome.next.join(" ")).toMatch(/Revoke this phone on each machine/);
  });

  it("changes nothing on a locked keychain, cache included", async () => {
    const fake = fakePort(PAIRED);
    fake.failNext("reset", "key_locked", "keystore locked");
    const outcome = await resetPhone(fake.port, fake.data);
    expect(fake.calls).toEqual(["reset"]);
    expect(outcome.tone).toBe("bad");
    expect(outcome.title).toBe("Nothing was reset");
    expect(outcome.erased).toEqual([]);
    expect(outcome.next).toEqual(["Unlock the phone and reset again."]);
  });

  it("says nothing was reset when a storage failure came before the commit", async () => {
    // Core TestLogoutPersistenceFailure: the new state can't be written; the old identity stays.
    const fake = fakePort(PAIRED);
    fake.failNext("reset", "storage", "cannot save reset state");
    const outcome = await resetPhone(fake.port, fake.data);
    expect(fake.calls).toEqual(["reset"]);
    expect(outcome.title).toBe("Nothing was reset");
  });

  it("reports a reset the core committed before a storage failure, and clears the caches", async () => {
    // Core logout_commit_sync_failure: the new identity is saved, then a sync fails.
    const fake = fakePort(PAIRED);
    fake.failNext("reset", "storage", "sync failed after commit", { committed: NEW_IDENTITY });
    const outcome = await resetPhone(fake.port, fake.data);
    expect(fake.calls).toEqual(["reset", "data.clearCache"]);
    expect(outcome.tone).toBe("warn");
    expect(outcome.title).toBe("Noli Mesh was reset, but it reported a problem");
    expect(outcome.erased).toContain("Every pairing");
    expect(outcome.erased).toContain("Cached threads and drafts on this phone");
    expect(outcome.problems.map((problem) => problem.raw)).toEqual([
      "storage: sync failed after commit",
    ]);
  });

  it("decides from the node's status, not an unrelated snapshot streamed during the call", async () => {
    // The node streams an unrelated change (still the old identity) while the
    // reset runs; the reset's own snapshot hasn't been streamed when it settles.
    const fake = fakePort(PAIRED);
    fake.failNext("reset", "storage", "sync failed after commit", {
      unrelated: { ...PAIRED, state: "starting" },
      committed: NEW_IDENTITY,
    });
    const outcome = await resetPhone(fake.port, fake.data);
    expect(fake.calls).toEqual(["reset", "data.clearCache"]);
    expect(outcome.title).toBe("Noli Mesh was reset, but it reported a problem");
  });

  it("keeps reset_incomplete committed although the stream hasn't caught up", async () => {
    const fake = fakePort(PAIRED);
    fake.failNext("reset", "reset_incomplete", "keystore failed", {
      unrelated: { ...PAIRED, state: "starting" },
      committed: NEW_IDENTITY,
    });
    const outcome = await resetPhone(fake.port, fake.data);
    expect(outcome.title).toBe("Noli Mesh was reset, with a key left to delete");
    expect(fake.calls).toEqual(["reset", "data.clearCache"]);
  });

  it("decides a forget from the node's status, not an unrelated snapshot", async () => {
    const fake = fakePort(PAIRED);
    fake.failNext("forget", "storage", "sync failed", {
      unrelated: { ...PAIRED, state: "starting" },
      committed: UNPAIRED_STUDIO,
    });
    const outcome = await forgetMachine(fake.port, fake.data, STUDIO);
    expect(outcome.title).toBe("Forgot studio");
    expect(fake.calls).toEqual([`forget ${SERVER_A}`, `data.forgetServer ${SERVER_A}`]);
  });

  it("says a reset with its old key left over replaced the identity, and how to finish", async () => {
    const fake = fakePort(PAIRED);
    fake.failNext("reset", "reset_incomplete", "keystore failed", { committed: NEW_IDENTITY });
    const outcome = await resetPhone(fake.port, fake.data);
    expect(fake.calls).toEqual(["reset", "data.clearCache"]);
    expect(outcome.tone).toBe("warn");
    expect(outcome.title).toBe("Noli Mesh was reset, with a key left to delete");
    expect(outcome.next.join(" ")).toMatch(/reset again to delete the old key/);
  });

  it("reports what a committed cache clear left over", async () => {
    const fake = fakePort(PAIRED);
    fake.leftovers = { filesLeft: 2, refreshError: new Error("streams didn't restart") };
    const outcome = await resetPhone(fake.port, fake.data);
    expect(outcome.erased).toContain("Cached threads and drafts on this phone");
    expect(outcome.next.join(" ")).toMatch(/2 cached files couldn't be deleted yet/);
    expect(outcome.problems.map((problem) => problem.raw)).toEqual([
      "Error: streams didn't restart",
    ]);
  });

  it("keeps the reset and reports a failed cache clear on its own", async () => {
    const fake = fakePort(PAIRED);
    fake.failNext("data.clearCache", "storage", "busy");
    const outcome = await resetPhone(fake.port, fake.data);
    expect(outcome.tone).toBe("warn");
    expect(outcome.title).toBe("Noli Mesh was reset");
    expect(outcome.erased).not.toContain("Cached threads and drafts on this phone");
    expect(outcome.problems.map((problem) => problem.raw)).toEqual(["storage: busy"]);
  });
});
