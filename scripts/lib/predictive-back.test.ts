/** @jest-environment node */
import { readFileSync } from "node:fs";
import path from "node:path";

import { backDispatches, predictiveBackProblems } from "./predictive-back";

// CoreBackPreview/ShellBackPreview lines captured on the CI emulator image
// (sdk_gphone64_x86_64, API 35 and 36, gesture navigation) for two edge
// swipes, from the preview build with the flag "true" (enabled) and the
// same build with predictiveBackGestureEnabled false (disabled).
const fixture = (name: string) =>
  readFileSync(
    path.join(__dirname, "..", "..", "tests", "fixtures", `back-navigation-${name}.txt`),
    "utf8",
  );
const APP = "codes.noli.mobile.preview";

describe.each(["api35", "api36"])("predictive back on %s", (api) => {
  it("passes when both gestures reach the app's predictive back callback", () => {
    expect(backDispatches(fixture(`${api}-enabled`), APP).map((d) => d.animationCallback)).toEqual([
      true,
      true,
    ]);
    expect(predictiveBackProblems(fixture(`${api}-enabled`), APP, 2)).toEqual([]);
  });

  it("fails when enableOnBackInvokedCallback is off", () => {
    expect(predictiveBackProblems(fixture(`${api}-disabled`), APP, 2)).toEqual([
      expect.stringMatching(/^gesture 1 went to the KEYCODE_BACK compatibility callback/),
      expect.stringMatching(/^gesture 2 went to the KEYCODE_BACK compatibility callback/),
    ]);
  });
});

describe("predictiveBackProblems", () => {
  it("fails when a gesture never reached the system's back navigation", () => {
    expect(predictiveBackProblems(fixture("api36-enabled"), APP, 3)).toEqual([
      `expected 3 back gestures for ${APP}, the system started 2`,
    ]);
  });

  it("ignores other packages' back navigations", () => {
    expect(backDispatches(fixture("api36-enabled"), "codes.noli.mobile.dev")).toEqual([]);
  });

  it("refuses a log line it cannot read rather than passing it", () => {
    const line = `startBackNavigation currentTask=Task{1 #8 type=standard A=10216:${APP}}, callbackInfo=null`;
    expect(() => backDispatches(line, APP)).toThrow(/without a callback's mIsAnimationCallback/);
  });
});
