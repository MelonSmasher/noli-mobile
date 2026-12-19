import { describe, expect, it } from "vite-plus/test";

import { resolveAutoModelPicked } from "./auto-model-picks";

describe("resolveAutoModelPicked", () => {
  it("is off wherever the machine does not offer Auto, whatever was chosen", () => {
    expect(resolveAutoModelPicked({ offered: false, choice: true, forNewThreads: true })).toBe(
      false,
    );
  });

  it("follows the draft's own choice, else Auto for new threads", () => {
    expect(resolveAutoModelPicked({ offered: true, choice: undefined, forNewThreads: true })).toBe(
      true,
    );
    expect(resolveAutoModelPicked({ offered: true, choice: undefined, forNewThreads: false })).toBe(
      false,
    );
    // A model picked over Auto stays picked though new threads start on Auto.
    expect(resolveAutoModelPicked({ offered: true, choice: false, forNewThreads: true })).toBe(
      false,
    );
    expect(resolveAutoModelPicked({ offered: true, choice: true, forNewThreads: false })).toBe(
      true,
    );
  });
});
