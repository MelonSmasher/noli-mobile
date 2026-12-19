import { describe, expect, it } from "vite-plus/test";

import { readServerUpdate, ServerUpdateNotStartedError } from "../../connection/mesh/server-update";
import { describeProblem } from "./problems";
import { serverUpdateText } from "./server-update-text";

const view = (fields: Record<string, unknown>) =>
  readServerUpdate({ status: 200, body: JSON.stringify({ v: 1, version: "0.2.0", ...fields }) });

describe("serverUpdateText", () => {
  it("names the newer version, or why the machine cannot install it itself", () => {
    expect(serverUpdateText(view({ canUpdate: true, offer: { version: "0.2.1" } }))).toBe(
      "Noli 0.2.1 is available.",
    );
    expect(
      serverUpdateText(
        view({ canUpdate: false, reason: "package_manager", offer: { version: "0.2.1" } }),
      ),
    ).toContain(".deb");
    expect(
      serverUpdateText(
        view({
          canUpdate: false,
          reason: "new_reason",
          offer: {
            version: "0.2.1",
          },
        }),
      ),
    ).toBe("It cannot update itself from here.");
    // Nothing newer: nothing to say, whatever stops it from updating.
    expect(serverUpdateText(view({ canUpdate: false, reason: "no_service" }))).toBeNull();
  });

  it("follows an update while it runs, and points at the machine once it did not finish", () => {
    expect(
      serverUpdateText(view({ canUpdate: true, attempt: { phase: "swapping", to: "0.2.1" } })),
    ).toBe("Updating to Noli 0.2.1…");
    expect(
      serverUpdateText(
        view({
          canUpdate: false,
          reason: "unresolved",
          attempt: { phase: "health_failed", to: "0.2.1" },
        }),
      ),
    ).toContain("noli update");
  });

  it("offers to update again after an update that failed before switching anything", () => {
    const failed = { phase: "failed", to: "0.2.1" };
    expect(
      serverUpdateText(view({ canUpdate: true, offer: { version: "0.2.1" }, attempt: failed })),
    ).toContain("Update again");
    expect(serverUpdateText(view({ canUpdate: true, attempt: failed }))).not.toContain(
      "Update again",
    );
  });

  it("adds nothing for an offline machine or a pairing that may not update it", () => {
    expect(serverUpdateText({ _tag: "unanswered", code: "unavailable" })).toBeNull();
    expect(serverUpdateText({ _tag: "notAllowed" })).toBeNull();
    expect(serverUpdateText({ _tag: "unanswered", code: "denied" })).toContain("no longer accepts");
  });
});

describe("an update that did not start", () => {
  it("says which machine did not answer, or why it did not start", () => {
    const problem = (code: string) =>
      describeProblem("update", new ServerUpdateNotStartedError({ code }));
    expect(problem("unavailable").detail).toContain("The machine didn't answer");
    expect(problem("update_refused").detail).toContain("Its row now shows");
    expect(problem("update_forbidden").detail).toContain("noli update");
    expect(problem("update_forbidden").title).toBe("Couldn't start the update");
  });
});
