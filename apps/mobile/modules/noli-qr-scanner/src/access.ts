import { requireOptionalNativeModule } from "expo";

import { type CameraAccess, cameraAccess, type NativeAccess } from "./logic";

export { type CameraAccess, cameraAccess } from "./logic";

interface NativeQrScannerModule {
  requestCameraAccess(): Promise<NativeAccess>;
}

const native = requireOptionalNativeModule<NativeQrScannerModule>("NoliQrScanner");

/**
 * Asks for the camera, showing the system prompt only if the user hasn't
 * answered it yet. Call it when the user taps Scan, never before: the app
 * asks for nothing at launch.
 */
export async function requestCameraAccess(): Promise<CameraAccess> {
  if (native === null) return "unavailable";
  return cameraAccess(await native.requestCameraAccess());
}
