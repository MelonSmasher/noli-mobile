package codes.noli.mobile.storage

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Scales an encoded image to fit `maxPixelSize` and encodes it as PNG, all in memory, so a
 * thumbnail never passes through a disk cache (section 9.3 of .noli-port/PORT-PLAN.md).
 */
internal fun pngThumbnail(base64: String, maxPixelSize: Int): String {
    require(maxPixelSize > 0) { "maxPixelSize must be positive" }
    val bytes = Base64.decode(base64, Base64.DEFAULT)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val longest = max(bounds.outWidth, bounds.outHeight)
    require(longest > 0) { "The image could not be decoded" }
    var sample = 1
    while (longest / (sample * 2) >= maxPixelSize) sample *= 2
    val decoded =
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw IllegalArgumentException("The image could not be decoded")
    val scale = maxPixelSize.toFloat() / max(decoded.width, decoded.height)
    val scaled =
        if (scale >= 1f) {
            decoded
        } else {
            Bitmap.createScaledBitmap(
                decoded,
                max(1, (decoded.width * scale).roundToInt()),
                max(1, (decoded.height * scale).roundToInt()),
                true,
            )
        }
    val output = ByteArrayOutputStream()
    try {
        check(scaled.compress(Bitmap.CompressFormat.PNG, 100, output)) { "The image could not be encoded" }
    } finally {
        if (scaled !== decoded) scaled.recycle()
        decoded.recycle()
    }
    return Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
}
