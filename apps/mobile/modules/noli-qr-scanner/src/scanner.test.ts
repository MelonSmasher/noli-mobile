import { describe, expect, it } from "vite-plus/test";

import { cameraAccess, firstCodeGate } from "./logic";

describe("the scanner", () => {
  it("lets through the first code of an activation only, and again after it restarts", () => {
    const gate = firstCodeGate();
    expect(gate.accept(false)).toBe(false);
    expect(gate.accept(true)).toBe(true);
    expect(gate.accept(true)).toBe(false);
    gate.reset();
    expect(gate.accept(true)).toBe(true);
  });

  it("tells a refusal the next Scan can ask again from one only Settings can lift", () => {
    expect(cameraAccess({ granted: true, canAskAgain: false })).toBe("granted");
    expect(cameraAccess({ granted: false, canAskAgain: true })).toBe("denied");
    expect(cameraAccess({ granted: false, canAskAgain: false })).toBe("blocked");
  });
});
