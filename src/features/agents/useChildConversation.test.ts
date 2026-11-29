import type { AgentOutput } from "@melonsmasher/noli-contracts";

import { outputPage } from "./__fixtures__/agents";
import { submissionFor, type ChildSubmission } from "./child-history";
import { fitSaved, SAVED_CHILD_BYTES, type SavedChild } from "./useChildConversation";

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const saved = (over: Partial<SavedChild>): SavedChild => ({
  bindingId: "binding-1",
  pages: [],
  submissions: [],
  returnedReport: null,
  ...over,
});

describe("fitSaved", () => {
  it("keeps a value that fits untouched", () => {
    const value = saved({ pages: [outputPage("c1", [["assistant", "short", 1]])] });
    expect(fitSaved(value)).toBe(value);
  });

  it("budgets a multibyte transcript in UTF-8 bytes, dropping the oldest pages", () => {
    // Each page is 30 000 UTF-16 units but 90 000 UTF-8 bytes.
    const pages = [1, 2, 3].map((n) =>
      outputPage("c1", [["assistant", "漢".repeat(30_000), n, `m${n}`]]),
    );
    const value = saved({ pages });
    expect(bytes(value)).toBeGreaterThan(SAVED_CHILD_BYTES);
    const fitted = fitSaved(value);
    expect(bytes(fitted)).toBeLessThanOrEqual(SAVED_CHILD_BYTES);
    expect(fitted.pages.map((page) => page.spans[0]!.id)).toEqual(["m2", "m3"]);
  });

  it("bounds accumulated sends, keeping the newest", () => {
    const submissions: ChildSubmission[] = Array.from({ length: 2_000 }, (_, n) =>
      submissionFor(`you:${n}`, `message ${n} ${"x".repeat(200)}`, "steer", [], n),
    );
    const fitted = fitSaved(saved({ submissions }));
    expect(bytes(fitted)).toBeLessThanOrEqual(SAVED_CHILD_BYTES);
    expect(fitted.submissions.length).toBeGreaterThan(0);
    expect(fitted.submissions.at(-1)!.id).toBe("you:1999");
  });

  it("drops a send together with the page its recorded message was in", () => {
    const old: AgentOutput = outputPage("c1", [
      ["assistant", "y".repeat(10_000), 1, "a0"],
      ["user", "check the tests", 10, "u0"],
    ]);
    const newer = outputPage("c1", [["assistant", "漢".repeat(65_000), 20, "a1"]]);
    const recorded = submissionFor("you:1", "check the tests", "steer", [], 5);
    const pending = submissionFor("you:2", "and the docs", "follow_up", [old, newer], 30);
    const fitted = fitSaved(saved({ pages: [old, newer], submissions: [recorded, pending] }));
    expect(fitted.pages.map((page) => page.spans[0]!.id)).toEqual(["a1"]);
    expect(fitted.submissions.map((sent) => sent.id)).toEqual(["you:2"]);
  });

  it("gives up the returned report last, and always fits", () => {
    const fitted = fitSaved(saved({ returnedReport: "報".repeat(100_000) }));
    expect(fitted.returnedReport).toBeNull();
    expect(bytes(fitted)).toBeLessThanOrEqual(SAVED_CHILD_BYTES);
  });
});
