import { describe, expect, it } from "vite-plus/test";

import { backgroundWorkLineSymbol } from "./background-work-symbol";

describe("the background-work status line's symbol", () => {
  it("is the ghost only while a sub-agent is among the work", () => {
    expect(backgroundWorkLineSymbol([{ kind: "command" }])).toBe("terminal");
    expect(backgroundWorkLineSymbol([{ kind: "monitor" }, { kind: "background_task" }])).toBe(
      "terminal",
    );
    expect(backgroundWorkLineSymbol([{ kind: "command" }, { kind: "subagent" }])).toBe("ghost");
  });
});
