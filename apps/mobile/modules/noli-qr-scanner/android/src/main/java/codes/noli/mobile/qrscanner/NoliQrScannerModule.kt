package codes.noli.mobile.qrscanner

import android.Manifest
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * `NoliQrScanner`: the camera permission and a QR-reading camera view for
 * pairing codes (`modules/noli-qr-scanner/src`).
 */
class NoliQrScannerModule : Module() {
    override fun definition() =
        ModuleDefinition {
            Name("NoliQrScanner")

            // Shows the system prompt only while the user hasn't answered it; JS
            // calls this when the user taps Scan. Resolves with `granted` and
            // `canAskAgain` (false once Android stops showing the prompt).
            AsyncFunction("requestCameraAccess") { promise: Promise ->
                Permissions.askForPermissionsWithPermissionsManager(
                    appContext.permissions,
                    promise,
                    Manifest.permission.CAMERA,
                )
            }

            View(QrScannerView::class) {
                Events("onCode", "onCameraError")

                Prop("active") { view: QrScannerView, active: Boolean ->
                    view.setActive(active)
                }

                OnViewDestroys { view: QrScannerView ->
                    view.release()
                }
            }
        }
}
