import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { renderStrings, STRINGS_FILE, translate } from "./strings.mts";

describe("the Maestro flows' strings", () => {
  it("are generated from the app's current catalogs (run strings.mts)", () => {
    expect(NodeFS.readFileSync(STRINGS_FILE, "utf8")).toBe(renderStrings());
  });

  it("are translated where the flows check German", () => {
    const de = translate("de");
    expect(de.settings).toBe("Einstellungen");
    expect(de.appearance).not.toBe("Appearance");
  });
});
