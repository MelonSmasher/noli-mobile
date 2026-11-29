import { requireOptionalNativeModule } from "expo";

/**
 * What the camera can do for a scan:
 * - `granted`: scan.
 * - `denied`: refused this time; the next Scan asks again (Android).
 * - `blocked`: refused for good; only the system Settings can allow it.
 * - `unavailable`: no scanner on this build (Jest, or a build without the module).
 */
export type CameraAccess = "granted" | "denied" | "blocked" | "unavailable";

/** The native answer (`NoliQrScannerModule.swift`, `NoliQrScannerModule.kt`). */
interface NativeAccess {
  readonly granted: boolean;
  readonly canAskAgain: boolean;
}

interface NativeQrScannerModule {
  requestCameraAccess(): Promise<NativeAccess>;
}

const native = requireOptionalNativeModule<NativeQrScannerModule>("NoliQrScanner");

/** Maps the platform's answer to what the scanner shows. */
export function cameraAccess(answer: NativeAccess): CameraAccess {
  if (answer.granted) return "granted";
  return answer.canAskAgain ? "denied" : "blocked";
}

/**
 * Asks for the camera, showing the system prompt only if the user hasn't
 * answered it yet. Call it when the user taps Scan, never before: the app
 * asks for nothing at launch.
 */
export async function requestCameraAccess(): Promise<CameraAccess> {
  if (native === null) return "unavailable";
  return cameraAccess(await native.requestCameraAccess());
}
