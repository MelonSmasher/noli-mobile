package codes.noli.mobile.storage

import android.content.ContentResolver
import android.net.Uri
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.io.OutputStream

/** Read size of a bounded copy: memory use stays at one buffer, whatever the source sends. */
private const val BUFFER_BYTES = 256 * 1024

/**
 * Copies [from] (a content:// or file:// URI) to [to] as one sequential
 * stream, and stops as soon as more than [maxBytes] have been read: the size
 * copied, or null (and no [to]) when the source is larger. Nothing asks the
 * source for its size or position, so a provider that hands out a pipe
 * (ParcelFileDescriptor.createPipe) works, and one that reports no size, or
 * a wrong one, is still bounded.
 */
fun copyBounded(
    resolver: ContentResolver,
    from: Uri,
    to: File,
    maxBytes: Long,
): Long? {
    to.delete()
    val input = resolver.openInputStream(from) ?: throw FileNotFoundException("No stream for $from")
    // A stream that fails part way leaves no truncated file behind.
    val total =
        try {
            input.use { source -> to.outputStream().use { target -> pump(source, target, maxBytes) } }
        } catch (error: Exception) {
            to.delete()
            throw error
        }
    if (total == null) to.delete()
    return total
}

/** Copies until end of stream, or null as soon as more than [maxBytes] were read. */
private fun pump(
    source: InputStream,
    target: OutputStream,
    maxBytes: Long,
): Long? {
    val buffer = ByteArray(BUFFER_BYTES)
    var total = 0L
    var read = source.read(buffer)
    while (read >= 0 && total + read <= maxBytes) {
        target.write(buffer, 0, read)
        total += read
        read = source.read(buffer)
    }
    return if (read >= 0) null else total
}
