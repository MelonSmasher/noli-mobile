package codes.noli.mobile.qrscanner

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The decoder the camera's frames go through, on the device's runtime, fed
 * the shared fixture: Noli 0.1's pairing hint as its producer encoded it
 * (UTF-8 ECI, one byte segment), whose name repeats 意, which a Shift JIS
 * reading would garble. Today's hint is ASCII; this is the harder case.
 */
@RunWith(AndroidJUnit4::class)
class QrDecoderTest {
    private val assets = InstrumentationRegistry.getInstrumentation().context.assets
    private val fixture: Bitmap = assets.open("pairing-hint.png").use(BitmapFactory::decodeStream)
    private val expected = assets.open("pairing-hint.txt").use { it.readBytes().toString(Charsets.UTF_8) }

    /** The bitmap as a camera's Y plane: one luminance byte per pixel, `stride` bytes per row. */
    private fun luminance(
        bitmap: Bitmap,
        stride: Int = bitmap.width,
    ): ByteArray {
        val out = ByteArray(stride * bitmap.height)
        for (y in 0 until bitmap.height) {
            for (x in 0 until bitmap.width) {
                val pixel = bitmap.getPixel(x, y)
                val grey = Color.red(pixel) * 299 + Color.green(pixel) * 587 + Color.blue(pixel) * 114
                out[y * stride + x] = (grey / 1000).toByte()
            }
        }
        return out
    }

    @Test
    fun readsThePairingHintExactlyAsUtf8() {
        assertEquals(expected, QrDecoder.decode(luminance(fixture), fixture.width, fixture.height))
    }

    @Test
    fun readsAFrameWhoseRowsArePadded() {
        val stride = fixture.width + 64
        assertEquals(expected, QrDecoder.decode(luminance(fixture, stride), fixture.width, fixture.height, stride))
    }

    @Test
    fun readsTheCodeTurnedSideways() {
        val quarterTurn = Matrix().apply { postRotate(90f) }
        val turned = Bitmap.createBitmap(fixture, 0, 0, fixture.width, fixture.height, quarterTurn, false)
        assertEquals(expected, QrDecoder.decode(luminance(turned), turned.width, turned.height))
    }

    @Test
    fun findsNothingInABlankFrame() {
        val blank = Bitmap.createBitmap(640, 480, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) }
        assertNull(QrDecoder.decode(luminance(blank), blank.width, blank.height))
    }
}
