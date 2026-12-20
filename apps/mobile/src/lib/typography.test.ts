import { describe, expect, it } from "vite-plus/test";

import { androidHyphenation } from "./typography";

describe("androidHyphenation", () => {
  it("hyphenates prose and labels", () => {
    expect(androidHyphenation(undefined)).toBe("normal");
    expect(androidHyphenation("text-sm font-noli-medium text-foreground")).toBe("normal");
  });

  it("never hyphenates code or chrome, whose words are identifiers", () => {
    expect(androidHyphenation("font-mono text-xs")).toBe("none");
    expect(androidHyphenation("text-2xs font-chrome")).toBe("none");
    expect(androidHyphenation("font-chrome")).toBe("none");
    expect(androidHyphenation("text-sm android:font-mono")).toBe("none");
    expect(androidHyphenation("font-chrome-medium text-chrome")).toBe("none");
    expect(androidHyphenation("font-chrome-bold")).toBe("none");
  });

  it("matches whole classes only", () => {
    expect(androidHyphenation("font-monolith")).toBe("normal");
    expect(androidHyphenation("not-font-mono")).toBe("normal");
    expect(androidHyphenation("font-chromeish")).toBe("normal");
  });
});
