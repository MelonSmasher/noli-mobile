import { COMPOSER_CONTEXT_KINDS } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  contextChipPresentation,
  contextReferenceLabel,
  issueStateTone,
  UNAVAILABLE_CONTEXT_CHIP_PRESENTATION,
} from "./composerChipPresentation";

describe("issue chips", () => {
  it("wear the issue's state as the desktop does", () => {
    expect(contextChipPresentation("issue", { state: { category: "open" } })).toEqual({
      accent: "#009f6e",
      icon: "circle-dot",
    });
    expect(contextChipPresentation("issue", { state: { category: "closed" } })).toEqual({
      accent: "#8a70dd",
      icon: "circle-check",
    });
    expect(
      contextChipPresentation("issue", {
        state: { category: "closed", closeReason: "completed" },
      }),
    ).toEqual({ accent: "#8a70dd", icon: "circle-check" });
    expect(
      contextChipPresentation("issue", {
        state: { category: "closed", closeReason: "not_planned" },
      }),
    ).toEqual({ accent: "#7f8793", icon: "circle-slash" });
  });

  it("claim no state when the record is not at hand", () => {
    expect(contextChipPresentation("issue")).toEqual({ accent: "#7f8793", icon: "circle-dot" });
  });

  it("call stopped work stopped, never done", () => {
    expect(issueStateTone({ category: "closed", closeReason: "duplicate" })).toBe("stopped");
    expect(issueStateTone({ category: "open", closeReason: "completed" })).toBe("open");
  });
});

describe("contextReferenceLabel", () => {
  it("labels an issue chip with its key, as the desktop does", () => {
    expect(
      contextReferenceLabel("#42 Read aloud should stop", { kind: "issue", displayKey: "#42" }),
    ).toBe("#42");
  });

  it("cleans a key that could break a message's link", () => {
    expect(contextReferenceLabel("x", { kind: "issue", displayKey: "ENG]7\n[a" })).toBe("ENG 7 a");
  });

  it("keeps every other reference's own label", () => {
    expect(contextReferenceLabel("notes.md", { kind: "file" })).toBe("notes.md");
    expect(contextReferenceLabel("Unknown", undefined)).toBe("Unknown");
  });
});

describe("context chip presentations", () => {
  it("cover every kind of context this version knows", () => {
    expect(
      COMPOSER_CONTEXT_KINDS.filter(
        (kind) => contextChipPresentation(kind) === UNAVAILABLE_CONTEXT_CHIP_PRESENTATION,
      ),
    ).toEqual([]);
  });

  it("show a kind this version does not know as unresolved, as the desktop does", () => {
    expect(contextChipPresentation("work-item")).toBe(UNAVAILABLE_CONTEXT_CHIP_PRESENTATION);
  });
});
