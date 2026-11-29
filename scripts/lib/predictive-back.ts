import { readFileSync } from "node:fs";

/**
 * Predictive back check. Every back gesture on Android 14+
 * goes through the system's back navigation, which logs (tag CoreBackPreview)
 * the window callback it dispatches to:
 *
 *   startBackNavigation currentTask=Task{… A=<uid>:<package>}, …,
 *     callbackInfo=OnBackInvokedCallbackInfo{…, mIsAnimationCallback=true, …}, …
 *
 * With android:enableOnBackInvokedCallback="true" that callback is the app's
 * own (AndroidX's OnBackPressedDispatcher registers an animation-capable
 * OnBackAnimationCallback), so the gesture reaches the app as a predictive
 * back. With the flag "false" (what Expo writes when predictiveBackGestureEnabled
 * is not true) the system ignores the app's registration and dispatches to
 * ViewRootImpl's compatibility callback, which only replays KEYCODE_BACK:
 * mIsAnimationCallback=false. The in-app result (a popped screen) is the same
 * either way, so the route alone cannot tell the two apart.
 */

export interface BackDispatch {
  readonly line: string;
  readonly animationCallback: boolean;
}

/** The back navigations the system started for `packageId`'s task, in order. */
export function backDispatches(logcat: string, packageId: string): BackDispatch[] {
  const task = `:${packageId}}`;
  return logcat
    .split("\n")
    .filter((line) => line.includes("startBackNavigation") && line.includes(task))
    .map((line) => {
      const flag =
        /callbackInfo=OnBackInvokedCallbackInfo\{[^}]*mIsAnimationCallback=(true|false)/.exec(
          line,
        )?.[1];
      if (flag === undefined) {
        throw new Error(`startBackNavigation without a callback's mIsAnimationCallback: ${line}`);
      }
      return { line: line.trim(), animationCallback: flag === "true" };
    });
}

/**
 * Problems with the gestures `packageId` received: not exactly `expected`
 * back navigations, or any of them dispatched to the KEYCODE_BACK
 * compatibility callback instead of the app's predictive back callback.
 */
export function predictiveBackProblems(
  logcat: string,
  packageId: string,
  expected: number,
): string[] {
  const dispatches = backDispatches(logcat, packageId);
  const problems: string[] = [];
  if (dispatches.length !== expected) {
    problems.push(
      `expected ${expected} back gestures for ${packageId}, the system started ${dispatches.length}`,
    );
  }
  for (const [index, dispatch] of dispatches.entries()) {
    if (!dispatch.animationCallback) {
      problems.push(
        `gesture ${index + 1} went to the KEYCODE_BACK compatibility callback, not the app's predictive back callback (is android:enableOnBackInvokedCallback "true"?)`,
      );
    }
  }
  return problems;
}

/** `check-predictive-back.ts <logcat file> <package> <expected gestures>` */
export function main(args: readonly string[]): number {
  const [file, packageId, count] = args;
  const expected = Number(count);
  if (!file || !packageId || !Number.isInteger(expected) || expected < 1) {
    console.error("usage: check-predictive-back.ts <logcat file> <package> <expected gestures>");
    return 2;
  }
  const problems = predictiveBackProblems(readFileSync(file, "utf8"), packageId, expected);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    return 1;
  }
  console.log(
    `${expected} back gestures reached ${packageId} through its predictive back callback.`,
  );
  return 0;
}
