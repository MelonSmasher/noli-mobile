import { describe, expect, it } from "vite-plus/test";

import { issueStateTone } from "./issueState";

describe("issueStateTone", () => {
  it("calls an open issue open, whatever reason it carries", () => {
    expect(issueStateTone({ category: "open" })).toBe("open");
    expect(issueStateTone({ category: "open", closeReason: "completed" })).toBe("open");
  });

  it("calls an issue closed as completed, or closed with no reason, done", () => {
    expect(issueStateTone({ category: "closed", closeReason: "completed" })).toBe("completed");
    expect(issueStateTone({ category: "closed" })).toBe("completed");
  });

  it("calls stopped work stopped, never done", () => {
    expect(issueStateTone({ category: "closed", closeReason: "not_planned" })).toBe("stopped");
    expect(issueStateTone({ category: "closed", closeReason: "duplicate" })).toBe("stopped");
  });
});
