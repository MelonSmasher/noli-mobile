/**
 * What the camera can do for a scan: `granted`; `denied` (the next Scan asks again, Android);
 * `blocked` (only the system Settings can allow it); `unavailable` (no scanner in this build).
 */
export type CameraAccess = "granted" | "denied" | "blocked" | "unavailable";

/** The native answer (`NoliQrScannerModule.swift`, `NoliQrScannerModule.kt`). */
export interface NativeAccess {
  readonly granted: boolean;
  readonly canAskAgain: boolean;
}

/** Maps the platform's answer to what the scanner shows. */
export function cameraAccess(answer: NativeAccess): CameraAccess {
  if (answer.granted) return "granted";
  return answer.canAskAgain ? "denied" : "blocked";
}

/**
 * The camera keeps reading frames after the first code; only that one counts, once per
 * activation.
 */
export function firstCodeGate() {
  let reported = false;
  return {
    accept(active: boolean): boolean {
      if (!active || reported) return false;
      reported = true;
      return true;
    },
    reset() {
      reported = false;
    },
  };
}
