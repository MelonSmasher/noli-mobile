package codes.noli.mobile.storage

import android.content.Context
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class BoundedCopyTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val target = File(context.cacheDir, "bounded-copy")

    private fun pipe(bytes: Long): Uri = Uri.parse("content://codes.noli.mobile.storage.test.pipe/pipe/$bytes")

    @Test
    fun copiesAWholePipe() {
        val copied = copyBounded(context.contentResolver, pipe(300_000), target, 1_000_000)
        assertEquals(300_000L, copied)
        assertEquals(300_000L, target.length())
    }

    @Test
    fun stopsReadingAPipePastTheLimit() {
        val max = 1_000_000L
        val copied = copyBounded(context.contentResolver, pipe(64L * 1024 * 1024), target, max)
        assertNull(copied)
        assertFalse(target.exists())
        // Read at most the limit plus one buffer, and the pipe's own buffer on the writer's side.
        Thread.sleep(200)
        assertTrue("writer got ${PipeProvider.written.get()}", PipeProvider.written.get() < max + 2 * 1024 * 1024)
    }

    @Test
    fun copiesAFileUri() {
        val source = File(context.cacheDir, "bounded-source").apply { writeBytes(ByteArray(1234) { 1 }) }
        assertEquals(1234L, copyBounded(context.contentResolver, Uri.fromFile(source), target, 2000))
        assertNull(copyBounded(context.contentResolver, Uri.fromFile(source), target, 1000))
    }
}
