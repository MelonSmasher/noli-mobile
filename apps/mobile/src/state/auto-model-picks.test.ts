import { describe, expect, it } from "vite-plus/test";

import { AUTO_MODEL_SELECTION, ProviderInstanceId } from "@noli/contracts";

import { draftOnAuto, resolveAutoModelPicked } from "./auto-model-picks";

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

describe("draftOnAuto", () => {
  const model = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };

  it("keeps a model saved with the draft over Auto for new threads, after a restart too", () => {
    expect(
      draftOnAuto({
        offered: true,
        choice: undefined,
        draftModelSelection: model,
        forNewThreads: true,
      }),
    ).toBe(false);
    expect(
      draftOnAuto({
        offered: true,
        choice: undefined,
        draftModelSelection: null,
        forNewThreads: true,
      }),
    ).toBe(true);
  });

  it("reads Auto saved in a draft the outbox handed back as Auto", () => {
    expect(
      draftOnAuto({
        offered: true,
        choice: undefined,
        draftModelSelection: AUTO_MODEL_SELECTION,
        forNewThreads: false,
      }),
    ).toBe(true);
    // A model picked over it since wins.
    expect(
      draftOnAuto({
        offered: true,
        choice: false,
        draftModelSelection: AUTO_MODEL_SELECTION,
        forNewThreads: false,
      }),
    ).toBe(false);
  });
});
