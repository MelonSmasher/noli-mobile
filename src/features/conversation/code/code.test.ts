import { textChunks } from "./CodeBlock";
import { DiffLineCache, diffLineKind, diffLines } from "./diff";
import {
  codeLanguage,
  HIGHLIGHT_CACHE_ENTRIES,
  HIGHLIGHT_IDLE_MS,
  HighlightCache,
  highlightRuns,
} from "./highlight";

describe("highlightRuns", () => {
  it("maps highlight.js scopes onto the theme's syntax tokens and keeps the exact text", () => {
    const code = 'const a = "x" < 1; // note';
    const runs = highlightRuns(code, "typescript");
    expect(runs.map((run) => run.text).join("")).toBe(code);
    expect(runs).toEqual(
      expect.arrayContaining([
        { text: "const", token: "keyword" },
        { text: '"x"', token: "string" },
        { text: "1", token: "number" },
        { text: "// note", token: "comment" },
      ]),
    );
  });

  it("decodes entities without ever producing markup", () => {
    const code = "<script>&amp;</script>";
    expect(
      highlightRuns(code, "xml")
        .map((run) => run.text)
        .join(""),
    ).toBe(code);
  });

  it("shows unknown and plain languages unhighlighted", () => {
    expect(codeLanguage("brainfuck")).toBeNull();
    expect(codeLanguage("ts extra")).toBe("ts");
    expect(highlightRuns("x", null)).toEqual([{ text: "x", token: null }]);
  });
});

describe("HighlightCache", () => {
  it("reuses a settled block's highlight and drops it after the idle TTL", () => {
    let now = 0;
    const cache = new HighlightCache(() => now);
    const first = cache.runs("let a = 1;", "javascript");
    expect(cache.runs("let a = 1;", "javascript")).toBe(first);
    expect(cache.computed).toBe(1);
    now = HIGHLIGHT_IDLE_MS + 1;
    cache.runs("other", "javascript");
    expect(cache.size).toBe(1);
    cache.runs("let a = 1;", "javascript");
    expect(cache.computed).toBe(3);
  });

  it("keeps at most HIGHLIGHT_CACHE_ENTRIES, evicting the least recently used", () => {
    const cache = new HighlightCache(() => 0);
    for (let index = 0; index <= HIGHLIGHT_CACHE_ENTRIES; index++)
      cache.runs(`x${index}`, "javascript");
    expect(cache.size).toBe(HIGHLIGHT_CACHE_ENTRIES);
    cache.runs("x0", "javascript");
    expect(cache.computed).toBe(HIGHLIGHT_CACHE_ENTRIES + 2);
  });
});

describe("diff lines", () => {
  it.each([
    ["+added", "add"],
    ["-removed", "remove"],
    ["@@ -1 +1 @@", "hunk"],
    ["PUT 3.=4:", "hunk"],
    ["CUT 7", "hunk"],
    ["REM", "plain"],
    ["REM file", "hunk"],
    ["MV dest", "hunk"],
    [" context", "plain"],
  ])("classifies %j as %s", (line, kind) => {
    expect(diffLineKind(line)).toBe(kind);
  });

  it("highlights only lines a streaming preview changed", () => {
    const cache = new DiffLineCache();
    diffLines("@@ -1 +1 @@\n-const a = 1;\n+const a = 2;", "typescript", cache);
    expect(cache.computed).toBe(3);
    const lines = diffLines(
      "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n+const b = 3;",
      "typescript",
      cache,
    );
    expect(cache.computed).toBe(4);
    expect(lines.map((line) => line.kind)).toEqual(["hunk", "remove", "add", "add"]);
  });
});

describe("textChunks", () => {
  it("splits at a late newline, never inside a surrogate pair, and rejoins exactly", () => {
    const text = `${"a".repeat(7)}\n${"b".repeat(5)}😀${"c".repeat(9)}`;
    const chunks = textChunks(text, 8);
    expect(chunks.join("")).toBe(text);
    expect(chunks[0]).toBe(`${"a".repeat(7)}\n`);
    for (const chunk of chunks) expect(/^[\uDC00-\uDFFF]/.test(chunk)).toBe(false);
  });

  it("keeps earlier chunks when text grows", () => {
    const base = "x\n".repeat(20);
    expect(textChunks(`${base}more`, 8).slice(0, 4)).toEqual(textChunks(base, 8).slice(0, 4));
  });
});
