package codes.noli.mobile.mesh

import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import codes.noli.mobile.mesh.transport.MeshStream
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean

/**
 * A dialled Mesh stream on Mesh Core's descriptor: one end of an AF_UNIX
 * SOCK_STREAM socketpair, blocking, owned from here on. [close] releases it
 * exactly once; [shutdown] wakes blocked reads and writes first, without
 * releasing the number, so no other open reuses it while a pump still holds
 * it (Linux does not wake a read blocked on a descriptor another thread
 * closes).
 */
internal class FdMeshStream(
  fd: Int
) : MeshStream {
  private val owner: ParcelFileDescriptor = ParcelFileDescriptor.adoptFd(fd)
  private val descriptor = owner.fileDescriptor
  private val released = AtomicBoolean(false)
  private val shut = AtomicBoolean(false)

  override fun read(
    buffer: ByteArray,
    offset: Int,
    length: Int
  ): Int {
    if (length == 0) return 0
    while (true) {
      try {
        val count = Os.read(descriptor, buffer, offset, length)
        return if (count == 0) -1 else count
      } catch (error: ErrnoException) {
        if (shut.get()) return -1
        // Interrupted before anything was read: try again.
        if (error.errno != OsConstants.EINTR) throw IOException(error)
      }
    }
  }

  override fun write(
    buffer: ByteArray,
    offset: Int,
    length: Int
  ) {
    var written = 0
    while (written < length) {
      val count =
        try {
          Os.write(descriptor, buffer, offset + written, length - written)
        } catch (error: ErrnoException) {
          if (error.errno == OsConstants.EINTR && !shut.get()) continue
          throw IOException(error)
        }
      // A blocking stream that takes nothing will never take the rest.
      if (count <= 0) throw IOException("The Mesh stream took no bytes.")
      written += count
    }
  }

  // Shutdown and close take one lock: a shutdown never reaches the number
  // after close released it (and another open may have reused it).
  override fun shutdown() {
    synchronized(this) {
      if (released.get() || !shut.compareAndSet(false, true)) return
      try {
        Os.shutdown(descriptor, OsConstants.SHUT_RDWR)
      } catch (ignored: ErrnoException) {
        // Already disconnected.
      }
    }
  }

  override fun close() {
    synchronized(this) {
      if (!released.compareAndSet(false, true)) return
      try {
        owner.close()
      } catch (ignored: IOException) {
        // Released either way.
      }
    }
  }
}
