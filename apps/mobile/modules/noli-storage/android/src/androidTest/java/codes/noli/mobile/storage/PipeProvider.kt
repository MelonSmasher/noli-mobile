package codes.noli.mobile.storage

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

/**
 * A provider that serves `content://…/pipe/<bytes>` as a pipe
 * (ParcelFileDescriptor.createPipe), as some sharing apps do: no size, and a
 * stream that can't seek. It counts what the reader actually pulled.
 */
class PipeProvider : ContentProvider() {
    companion object {
        val written = AtomicLong()
    }

    override fun onCreate(): Boolean = true

    override fun openFile(
        uri: Uri,
        mode: String,
    ): ParcelFileDescriptor {
        val size = uri.lastPathSegment!!.toLong()
        val (read, write) = ParcelFileDescriptor.createPipe()
        written.set(0)
        thread {
            ParcelFileDescriptor.AutoCloseOutputStream(write).use { out ->
                val chunk = ByteArray(64 * 1024) { 7 }
                var left = size
                try {
                    while (left > 0) {
                        val n = minOf(left, chunk.size.toLong()).toInt()
                        out.write(chunk, 0, n)
                        written.addAndGet(n.toLong())
                        left -= n
                    }
                } catch (_: IOException) {
                    // The reader stopped (EPIPE): what it pulled is in `written`.
                }
            }
        }
        return read
    }

    override fun getType(uri: Uri): String = "application/octet-stream"

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? = null

    override fun insert(
        uri: Uri,
        values: ContentValues?,
    ): Uri? = null

    override fun delete(
        uri: Uri,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = 0

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = 0
}
