import { describe, expect, it } from "vite-plus/test";

import { androidHyphenation, styleFontFamily } from "./typography";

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

  it("follows the font class that applies last", () => {
    expect(androidHyphenation("font-mono text-sm font-sans")).toBe("normal");
    expect(androidHyphenation("font-noli-medium font-chrome")).toBe("none");
    expect(androidHyphenation("font-sans android:font-mono")).toBe("none");
    expect(androidHyphenation("android:font-mono font-sans")).toBe("none");
    expect(androidHyphenation("font-chrome font-bold")).toBe("normal");
    expect(androidHyphenation("font-mono font-medium")).toBe("normal");
    expect(androidHyphenation("font-mono ios:font-sans")).toBe("none");
  });

  it("follows a font family set through style over the classes", () => {
    expect(androidHyphenation(undefined, "JetBrainsMono-Bold")).toBe("none");
    expect(androidHyphenation("font-sans", "monospace")).toBe("none");
    expect(androidHyphenation(undefined, "MesloLGS-NF-Regular")).toBe("none");
    expect(androidHyphenation("font-mono", "Inter-Regular")).toBe("normal");
  });
});

describe("styleFontFamily", () => {
  it("reads the font family a style sets, the last one winning", () => {
    expect(styleFontFamily(undefined)).toBeUndefined();
    expect(styleFontFamily({ color: "red" })).toBeUndefined();
    expect(styleFontFamily({ fontFamily: "Inter-Regular" })).toBe("Inter-Regular");
    expect(
      styleFontFamily([
        { fontFamily: "Inter-Regular" },
        [false, { fontFamily: "monospace" }],
        null,
      ]),
    ).toBe("monospace");
    // A later `fontFamily: undefined` clears an earlier family, as flattening does.
    expect(
      styleFontFamily([{ fontFamily: "JetBrainsMono-Bold" }, { fontFamily: undefined }]),
    ).toBeUndefined();
  });
});
