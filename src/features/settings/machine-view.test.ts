import type { PairedMachine } from "../onboarding/machines";
import { serverInfo as info } from "./__fixtures__/server";
import { machineView, setupProblem } from "./machine-view";
import { updateText } from "./server-info";

const NOW = Date.parse("2026-10-19T12:00:00Z");
const NEVER = { lastConnectedMs: null, unreachableSinceMs: null };
const studio = (status: PairedMachine["status"], note: string | null = null): PairedMachine => ({
  instanceId: "a".repeat(64),
  name: "studio",
  status,
  note,
});

describe("setupProblem", () => {
  it("is null for a ready machine and names each unprepared state", () => {
    expect(setupProblem("studio", info())).toBeNull();
    expect(setupProblem("studio", null)).toBeNull();
    expect(setupProblem("studio", info({ agents: [] }))).toBe(
      "Oh My Pi isn't installed on studio.",
    );
    expect(
      setupProblem(
        "studio",
        info({ agents: [{ id: "omp", name: "Oh My Pi", state: "error", detail: "exit 1" }] }),
      ),
    ).toBe("Oh My Pi doesn't start on studio: exit 1");
    expect(setupProblem("studio", info({ omp_setup: { install: { step: "downloading" } } }))).toBe(
      "Noli is setting up the agent on studio (downloading).",
    );
    expect(
      setupProblem(
        "studio",
        info({ omp_setup: { install: { step: "verifying", error: "bad hash" } } }),
      ),
    ).toBe("Setting up the agent on studio failed: bad hash");
  });
});

describe("machineView", () => {
  it("turns a connected machine whose agent isn't ready into Setup needed, pointing at desktop", () => {
    const view = machineView(
      studio({ kind: "connected" }),
      undefined,
      info({ agents: [] }),
      NEVER,
      NOW,
    );
    expect(view.status).toEqual({ kind: "setupNeeded" });
    expect(view.note).toMatch(/Finish setup in the Noli desktop app on studio/);
  });

  it("never lets server info override a refusal", () => {
    const view = machineView(
      studio({ kind: "revoked" }, "gone"),
      undefined,
      info({ agents: [] }),
      NEVER,
      NOW,
    );
    expect(view.status).toEqual({ kind: "revoked" });
    expect(view.note).toBe("gone");
  });

  it("says the stage of an attempt, the retry, and when the phone last reached it", () => {
    const connecting = machineView(
      studio({ kind: "connecting" }),
      { state: "connecting", attempt: 1, stage: "mesh" },
      null,
      NEVER,
      NOW,
    );
    expect(connecting.progress).toBe("Reaching it over Noli Mesh.");
    expect(connecting.seen).toBe("This phone hasn't reached it yet.");
    const retry = machineView(
      studio({ kind: "sleeping" }),
      {
        state: "reconnecting",
        attempt: 4,
        code: "server_unreachable",
        reason: "x",
        retryInMs: 7600,
      },
      null,
      {
        lastConnectedMs: NOW - 2 * 3_600_000,
        unreachableSinceMs: Date.parse("2026-10-19T10:05:00Z"),
      },
      NOW,
    );
    expect(retry.progress).toBe("Trying again in 8 s (attempt 4).");
    expect(retry.seen).toMatch(/^Not connected since \d\d:\d\d, last connected 2 h ago\.$/);
  });
});

describe("updateText", () => {
  it("words each state of an update check, read only", () => {
    expect(updateText(undefined)).toBe("Not reported");
    const base = { can_update: true, checking: false, updating: false, current_version: "14.2.0" };
    expect(updateText({ ...base, checked_ms: NOW })).toBe("14.2.0, up to date");
    expect(updateText({ ...base, available_version: "14.3.0" })).toBe("14.2.0, 14.3.0 available");
    expect(updateText({ ...base, error: "offline", error_kind: "check" })).toBe(
      "14.2.0, update check failed: offline",
    );
    expect(updateText({ ...base, updating: true, phase: "downloading" })).toBe(
      "14.2.0, downloading the update",
    );
  });
});
