import { lexMarkdown, splitStreaming } from "./lexer";

describe("splitStreaming", () => {
  it.each([
    ["", "", ""],
    ["one line", "", "one line"],
    ["para one\n\npara two", "para one\n\n", "para two"],
    ["a\n\nb\n\nc grows", "a\n\nb\n\n", "c grows"],
    ["intro\n\n```ts\nconst a = 1;\n\nconst b", "intro\n\n", "```ts\nconst a = 1;\n\nconst b"],
    ["```ts\nx\n\ny\n```\n\nafter", "```ts\nx\n\ny\n```\n\n", "after"],
    ["~~~\nopen\n\nstill open", "", "~~~\nopen\n\nstill open"],
  ])("splits %j", (source, settled, tail) => {
    expect(splitStreaming(source)).toEqual({ settled, tail });
  });

  it("keeps the complete part stable while the tail grows, and loses nothing", () => {
    const base = "## Title\n\nFirst paragraph.\n\n";
    let previous: string | null = null;
    for (const tail of ["Sec", "Second para", "Second paragraph with `code`"]) {
      const parts = splitStreaming(base + tail);
      expect(parts.settled + parts.tail).toBe(base + tail);
      if (previous !== null) expect(parts.settled).toBe(previous);
      previous = parts.settled;
    }
  });

  it("lexes streaming text without caching it", () => {
    const a = lexMarkdown("streaming tail", { cache: false });
    expect(lexMarkdown("streaming tail", { cache: false })).not.toBe(a);
    const settled = lexMarkdown("settled text");
    expect(lexMarkdown("settled text")).toBe(settled);
  });
});
