import { ProviderInstanceId } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { withPrewalkSide } from "./prewalk-policy";

const planner = { instanceId: ProviderInstanceId.make("claude"), model: "opus" };
const implementer = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };

describe("withPrewalkSide", () => {
  it("sets one side and keeps the other side and automatic prewalk", () => {
    expect(withPrewalkSide({ auto: "suggest", into: implementer }, "from", planner)).toEqual({
      auto: "suggest",
      from: planner,
      into: implementer,
    });
  });

  it("omits a cleared side, so it follows the thread's model again", () => {
    const cleared = withPrewalkSide({ auto: "on", from: planner, into: implementer }, "into", null);
    expect(cleared).toEqual({ auto: "on", from: planner });
    expect("into" in cleared).toBe(false);
  });
});
