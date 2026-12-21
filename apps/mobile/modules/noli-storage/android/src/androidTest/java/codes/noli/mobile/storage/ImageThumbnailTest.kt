package codes.noli.mobile.storage

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream

/** The in-memory favicon thumbnail: scaled to fit, encoded as PNG, never written to disk. */
@RunWith(AndroidJUnit4::class)
class ImageThumbnailTest {
    private fun encoded(width: Int, height: Int, format: Bitmap.CompressFormat): String {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.BLUE) }
        val output = ByteArrayOutputStream()
        bitmap.compress(format, 90, output)
        return Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
    }

    private fun decode(base64: String): BitmapFactory.Options {
        val bytes = Base64.decode(base64, Base64.DEFAULT)
        return BitmapFactory.Options().apply {
            inJustDecodeBounds = true
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, this)
        }
    }

    @Test
    fun scalesALargeImageToFitAndEncodesPng() {
        val thumbnail = decode(pngThumbnail(encoded(512, 256, Bitmap.CompressFormat.JPEG), 96))
        assertEquals(96, thumbnail.outWidth)
        assertEquals(48, thumbnail.outHeight)
        assertEquals("image/png", thumbnail.outMimeType)
    }

    @Test
    fun leavesASmallImageItsSize() {
        val thumbnail = decode(pngThumbnail(encoded(32, 32, Bitmap.CompressFormat.PNG), 96))
        assertEquals(32, thumbnail.outWidth)
        assertEquals(32, thumbnail.outHeight)
    }

    @Test
    fun rejectsBytesThatAreNotAnImage() {
        assertThrows(IllegalArgumentException::class.java) {
            pngThumbnail(Base64.encodeToString("not an image".toByteArray(), Base64.NO_WRAP), 96)
        }
    }
}
