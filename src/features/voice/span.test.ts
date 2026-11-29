import { locateSpan, openSpan, removeSpan, spanText, writeSpan, type Span } from "./span";

/** Writes each transcript in turn, as partial results arrive. */
function dictate(prose: string, caret: number, ...transcripts: string[]) {
  let span: Span = openSpan(prose, caret);
  let current = prose;
  for (const transcript of transcripts) {
    const write = writeSpan(span, current, transcript);
    if (!write) continue;
    span = write.span;
    current = write.prose;
  }
  return { span, prose: current };
}

describe("the provisional span", () => {
  it("inserts at the caret and leaves the text on both sides as it was", () => {
    const { prose } = dictate("Fix the bug.Then ship", 12, "and add", "and add a test");
    expect(prose).toBe("Fix the bug. and add a test Then ship");
  });

  it("replaces each partial with the next, then with the final text", () => {
    const { prose, span } = dictate("", 0, "hello", "hello wor", "Hello world.");
    expect(prose).toBe("Hello world.");
    expect(span.text).toBe("Hello world.");
  });

  it("separates the transcript from a word on either side, not from punctuation", () => {
    expect(spanText("next", "end", "start")).toBe(" next ");
    expect(spanText("next", "end ", ", then")).toBe("next");
    expect(spanText("next", "", "")).toBe("next");
    expect(spanText("  ", "a", "b")).toBe("");
  });

  it("lets go after any edit, before, inside or after it, and writes nothing more", () => {
    const { span, prose } = dictate("Intro ", 6, "one");
    for (const edited of [`${prose} typed`, `Longer ${prose}`, prose.replace("one", "two")]) {
      expect(locateSpan(span, edited)).toBeNull();
      expect(writeSpan(span, edited, "one two")).toBeNull();
      expect(removeSpan(span, edited)).toBeNull();
    }
  });

  it("never claims the user's own repeated word as its span", () => {
    // "one" + dictated "one" at the start; the user deletes the dictated word
    // and types a space after theirs: the same text a span-shaped guess would own.
    const { span, prose } = dictate("one", 0, "one");
    expect(prose).toBe("one one");
    expect(span.text).toBe("one ");
    const edited = "one ";
    expect(removeSpan(span, edited)).toBeNull();
    expect(writeSpan(span, edited, "one two")).toBeNull();
  });

  it("cancel takes out exactly the span and its separators", () => {
    const { span, prose } = dictate("keep this.and this", 10, "drop me");
    expect(prose).toBe("keep this. drop me and this");
    expect(removeSpan(span, prose)).toBe("keep this.and this");
  });

  it("an empty final result removes the provisional text", () => {
    expect(dictate("start", 5, "uh", "").prose).toBe("start");
  });

  it("clamps a caret past the end of the text", () => {
    expect(dictate("abc", 99, "d").prose).toBe("abc d");
  });
});
