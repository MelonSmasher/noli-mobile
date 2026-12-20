import { describe, expect, it } from "vite-plus/test";

import {
  backgroundWorkLineSymbol,
  backgroundWorkSymbol,
  noticeSymbol,
} from "./background-work-symbol";

describe("the background-work status line's symbol", () => {
  it("is the ghost only while a sub-agent is among the work", () => {
    expect(backgroundWorkLineSymbol([{ kind: "command" }])).toBe("terminal");
    expect(backgroundWorkLineSymbol([{ kind: "monitor" }, { kind: "background_task" }])).toBe(
      "terminal",
    );
    expect(backgroundWorkLineSymbol([{ kind: "command" }, { kind: "subagent" }])).toBe("ghost");
  });
});

describe("one piece of background work's symbol", () => {
  it("is the ghost for a sub-agent, the clock for a monitor, and the terminal otherwise", () => {
    expect(backgroundWorkSymbol("subagent")).toBe("ghost");
    expect(backgroundWorkSymbol("monitor")).toBe("clock");
    expect(backgroundWorkSymbol("command")).toBe("terminal");
    expect(backgroundWorkSymbol("background_task")).toBe("terminal");
  });
});

describe("a notice's symbol", () => {
  it("is the alert when it failed, whatever its source, as on web", () => {
    expect(noticeSymbol({ outcome: "failed", source: { kind: "subagent" } })).toBe("alert");
    expect(noticeSymbol({ outcome: "failed", source: { kind: "command" } })).toBe("alert");
  });

  it("is the ghost for a sub-agent's or delegated task's notice that didn't fail", () => {
    expect(noticeSymbol({ outcome: "completed", source: { kind: "subagent" } })).toBe("ghost");
    expect(
      noticeSymbol({ outcome: "cancelled", source: { kind: "delegated_task", taskIds: [] } }),
    ).toBe("ghost");
  });

  it("leaves other notices to the feed's symbol", () => {
    expect(noticeSymbol({ outcome: "completed", source: { kind: "command" } })).toBeNull();
  });
});
