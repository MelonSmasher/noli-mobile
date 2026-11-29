import { act, fireEvent, screen } from "@testing-library/react-native";
import { useState } from "react";

import { ComposerInput } from "./ComposerInput";
import { renderComposer } from "./testing/render";

// Fast typing (XCUITest on a physical iPhone) once dropped and
// joined lines. The draft's text reaches `value` a frame or more after each
// keystroke: a late echo of typing never replaces newer native text, and an
// edit from outside (a newer `revision`) always does, even with the same text.

/**
 * A parent like the composer: typing echoes into `value` later, when the test
 * says (`lag`/`flush`); `replace` is an edit from outside (editor_text, clear
 * on send, a chip or menu accept), which advances the revision.
 */
function harness(initial = "") {
  const typed: string[] = [];
  const echoes: string[] = [];
  let update: (next: { value: string; revision: number }) => void = () => undefined;
  let revision = 0;
  function Parent() {
    const [state, set] = useState({ value: initial, revision: 0 });
    update = set;
    return (
      <ComposerInput
        value={state.value}
        revision={state.revision}
        placeholder="Message"
        accessibilityLabel="Message"
        editable
        onChangeText={(text) => {
          typed.push(text);
          echoes.push(text);
        }}
        onCursor={() => undefined}
        onKeyCommand={() => undefined}
        testID="input"
      />
    );
  }
  const echo = (value: string) => act(async () => update({ value, revision }));
  return {
    Parent,
    typed,
    /**
     * Delivers, late, the text typed `behind` keystrokes ago, as the store
     * does: it publishes its newest text once a frame and the render lands
     * after more keystrokes; older texts are never delivered.
     */
    lag: async (behind: number) => {
      const drop = echoes.length - behind;
      if (drop <= 0) return;
      await echo(echoes.splice(0, drop).at(-1)!);
    },
    flush: async () => {
      for (const text of echoes.splice(0)) await echo(text);
    },
    replace: (value: string) => {
      revision++;
      echoes.length = 0;
      return act(async () => update({ value, revision }));
    },
  };
}

const shown = () => screen.getByTestId("input").props.value as string;
const type = (text: string) => fireEvent.changeText(screen.getByTestId("input"), text);

/** Types `text` after `from` one character at a time, as the native input reports it. */
async function typeAll(text: string, from = "", onEach: (index: number) => Promise<void>) {
  for (let index = 1; index <= text.length; index++) {
    await type(from + text.slice(0, index));
    await onEach(index);
  }
}

describe("ComposerInput under fast typing", () => {
  const LINES = Array.from({ length: 20 }, (_, index) => `drive test line ${index + 1}`).join("\n");

  it("keeps every character in order while the value echoes late", async () => {
    const h = harness();
    await renderComposer(<h.Parent />);
    await typeAll(LINES, "", async (index) => {
      expect(shown()).toBe(LINES.slice(0, index));
      if (index % 3 === 0) await h.lag(index % 2 === 0 ? 1 : 2);
      expect(shown()).toBe(LINES.slice(0, index));
    });
    await h.flush();
    expect(shown()).toBe(LINES);
    expect(h.typed.at(-1)).toBe(LINES);
  });

  it("applies an outside clear whose text matches something typed earlier", async () => {
    const h = harness("saved");
    await renderComposer(<h.Parent />);
    // Delete to "", then type "new" before the draft publishes again.
    await type("");
    await typeAll("new", "", async () => undefined);
    await h.lag(3); // the deletion's echo, ""
    expect(shown()).toBe("new");
    // An OMP editor_text (or clear on send) empties the draft.
    await h.replace("");
    expect(shown()).toBe("");
  });

  it("applies an outside clear when the value was already empty", async () => {
    const h = harness();
    await renderComposer(<h.Parent />);
    await typeAll("abc", "", async () => undefined);
    // Nothing published yet: `value` is still "" when the clear arrives.
    await h.replace("");
    expect(shown()).toBe("");
    await typeAll("x", "", async () => undefined);
    expect(shown()).toBe("x");
  });

  it("keeps repeated text in order while echoes of the same strings come back late", async () => {
    const h = harness();
    await renderComposer(<h.Parent />);
    for (const text of ["a", "aa", "a", "aa", "a", "aa", "aaa"]) {
      await type(text);
      await h.lag(1);
      expect(shown()).toBe(text);
    }
    await h.flush();
    expect(shown()).toBe("aaa");
    // An outside edit with the same text as the input still lands as an edit.
    await type("aaab");
    await h.replace("aaa");
    expect(shown()).toBe("aaa");
  });

  it("keeps a paste when an older echo arrives after it", async () => {
    const h = harness();
    await renderComposer(<h.Parent />);
    await typeAll("ab", "", async () => undefined);
    const pasted = `ab${"pasted text ".repeat(200)}`;
    await type(pasted);
    await h.lag(1); // "ab", the text before the paste
    expect(shown()).toBe(pasted);
    await h.flush();
    expect(shown()).toBe(pasted);
  });
});
