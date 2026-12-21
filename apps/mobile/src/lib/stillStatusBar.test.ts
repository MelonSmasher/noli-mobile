import { describe, expect, it } from "vite-plus/test";

import { stillStatusBarStyle } from "./stillStatusBar";

describe("the status bar over a still screen", () => {
  it("draws dark icons on the light canvas and light icons on the dark one (issue #269)", () => {
    expect(stillStatusBarStyle(false)).toBe("dark-content");
    expect(stillStatusBarStyle(true)).toBe("light-content");
  });
});
