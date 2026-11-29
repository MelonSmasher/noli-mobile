import { defaultWorktree, threadsCreateCommand } from "./create";
import { machineAvailability } from "./machines";
import { cloneDestination, folderTarget, repoNameFrom, tildePath } from "./paths";

// The first-send flow is tested through the real data layer in
// NewThreadDraftScreen.test.tsx.

describe("threads.create", () => {
  it("never sends a worktree or base for a projectless chat or non-Git project", () => {
    const settings = { approval: "agent_default" as const };
    expect(
      threadsCreateCommand({ project: null, worktree: true, base: "refs/x", settings, title: " " }),
    ).toEqual({
      command: "threads.create",
      project_id: null,
      settings,
      worktree: false,
      base: null,
      title: null,
    });
    expect(
      threadsCreateCommand({
        project: { id: "p", is_git: true },
        worktree: true,
        base: "refs/remotes/origin/main",
        settings,
        title: "T",
      }),
    ).toMatchObject({ worktree: true, base: "refs/remotes/origin/main", title: "T" });
    expect(
      threadsCreateCommand({
        project: { id: "p", is_git: false },
        worktree: true,
        base: "b",
        settings,
        title: "",
      }),
    ).toMatchObject({
      worktree: false,
      base: null,
    });
  });

  it("defaults to a worktree for Git projects unless the machine prefers the checkout", () => {
    expect(defaultWorktree({ is_git: true }, null)).toBe(true);
    expect(defaultWorktree({ is_git: true }, { default_workspace: "checkout" })).toBe(false);
    expect(defaultWorktree({ is_git: false }, null)).toBe(false);
  });
});

describe("remote paths", () => {
  it("derives clone folders and creation targets on the machine", () => {
    expect(repoNameFrom("git@host:team/noli.git")).toBe("noli");
    expect(cloneDestination("https://host/team/noli.git/", null)).toBe("~/noli");
    expect(cloneDestination("", "/src")).toBe("");
    expect(folderTarget("/src", true, "new")).toBe("/src/new");
    expect(folderTarget("/src", true, "a/b")).toBeNull();
    expect(tildePath("/home/me/src", "/home/me")).toBe("~/src");
  });
});

describe("machine step", () => {
  it("allows only connected machines with OMP and keeps failure codes verbatim", () => {
    const facts = (connection: Parameters<typeof machineAvailability>[0]["connection"]) => ({
      label: "W",
      connection,
      cachedAtMs: null,
    });
    expect(
      machineAvailability(
        facts({
          state: "connected",
          method: "direct",
          serverId: "s",
          sessionId: "1",
          features: [],
        }),
        [],
        0,
      ).selectable,
    ).toBe(true);
    const omp = machineAvailability(
      facts({ state: "connected", method: "direct", serverId: "s", sessionId: "1", features: [] }),
      [{ id: "omp", state: "not_installed", detail: "" } as never],
      0,
    );
    expect(omp).toMatchObject({ selectable: false, reason: "OMP isn't installed" });
    expect(machineAvailability(facts({ state: "offline" }), [], 0)).toMatchObject({
      selectable: false,
      reason: "Offline",
    });
  });
});
