package codes.noli.mobile.qrscanner

import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/**
 * Reads one QR code from a greyscale frame (CameraX's Y plane) with ZXing,
 * on the device. A code that names its character set with an ECI (Noli's
 * pairing codes name UTF-8) is decoded in that set; one that doesn't is read
 * as UTF-8, never guessed as Shift JIS.
 */
object QrDecoder {
    private val hints =
        mapOf(
            DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
            DecodeHintType.CHARACTER_SET to "UTF-8",
            DecodeHintType.TRY_HARDER to true,
        )

    /**
     * The text of the QR code in `luminance` (one byte per pixel, `rowStride`
     * bytes per row), or null if none is readable.
     */
    fun decode(
        luminance: ByteArray,
        width: Int,
        height: Int,
        rowStride: Int = width,
    ): String? {
        val source = PlanarYUVLuminanceSource(luminance, rowStride, height, 0, 0, width, height, false)
        // A new reader per frame: QRCodeReader keeps per-decode state.
        return try {
            QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)), hints).text
        } catch (_: ReaderException) {
            null
        }
    }
}
