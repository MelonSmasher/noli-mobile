import { preferenceEntry, preferences, SAMPLE_PREFERENCES } from "./__fixtures__/server";
import { shownPreferences } from "./server-preferences";

describe("shownPreferences", () => {
  it("shows only what shapes this phone, in a fixed order, with desktop's values", () => {
    const shown = shownPreferences(
      preferences([
        preferenceEntry({
          key: { field: "task_dismissal" },
          effective: { field: "task_dismissal", value: 300 },
          source: "fleet",
        }),
        preferenceEntry({
          key: { field: "refresh_interval_secs" },
          effective: { field: "refresh_interval_secs", value: 60 },
        }),
        preferenceEntry({
          key: { field: "default_workspace" },
          effective: { field: "default_workspace", value: "worktree" },
          source: "this_machine",
        }),
        preferenceEntry({
          key: { field: "auto_settle_after_days" },
          effective: { field: "auto_settle_after_days", value: null },
        }),
      ]),
    );
    expect(shown.map(({ label, value, source }) => [label, value, source])).toEqual([
      ["New threads start in", "A new worktree", "Set for this machine"],
      ["Settle inactive threads after", "Never", "Default"],
      ["Dismiss finished task lists after", "5 minutes", "Set for all machines"],
    ]);
  });

  it("names a fleet conflict's candidates and what applies meanwhile", () => {
    const merge = shownPreferences(SAMPLE_PREFERENCES).find(
      (pref) => pref.field === "auto_settle_on_merge",
    );
    expect(merge).toMatchObject({
      label: "Settle merged pull/merge requests",
      value: "Off",
      conflict: true,
      source:
        "Machines disagree (On from studio, Off from laptop). Using the default until it's resolved.",
    });
  });
});
