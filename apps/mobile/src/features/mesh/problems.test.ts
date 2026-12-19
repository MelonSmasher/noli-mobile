import { describe, expect, it } from "vite-plus/test";

import { MeshMachineStoreError } from "../../connection/mesh/machines-document";
import { describeProblem, problemCode } from "./problems";

describe("a store that could not save", () => {
  it("tells a hand-over that trying again is safe", () => {
    const error = new MeshMachineStoreError({ operation: "save", cause: "locked" });
    expect(problemCode(error)).toBe("store");
    const handOver = describeProblem("handOver", error);
    expect(handOver.detail).toContain("safe to try again");
    expect(handOver.raw).toContain("store");
    expect(describeProblem("forget", error).detail).not.toContain("safe to try again");
  });

  it("says a failed read changed nothing", () => {
    const error = new MeshMachineStoreError({ operation: "load", cause: "locked" });
    expect(problemCode(error)).toBe("store_load");
    expect(describeProblem("handOver", error).detail).toContain("nothing changed");
  });
});
