package codes.noli.mobile.mesh.transport

import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket

/**
 * One paired machine's loopback listener on 127.0.0.1. It only accepts; what
 * happens to an accepted connection (refused at once, or bridged by a
 * [MeshForwarder]) is the transport's decision.
 *
 * It is bound once per process and kept bound, so the port cannot change
 * hands while the app runs: an Android process keeps its listeners in the
 * background. [rebind] exists for parity with iOS, where a resumed listener
 * may be dead; Android does not need it.
 */
internal class MeshListener(
  val instanceId: String,
  private val accept: (Socket) -> Unit
) {
  private val lock = Any()
  private var server: ServerSocket? = null
  private var boundPort = 0

  /** The last port it was bound on, which [restore] asks for first. */
  private var lastPort = 0

  val port: Int get() = synchronized(lock) { boundPort }

  /** The last port it was bound on, also while unbound. */
  val lastBoundPort: Int get() = synchronized(lock) { lastPort }

  /** Binds 127.0.0.1:[requested] (0 picks one) and starts accepting. */
  fun bind(requested: Int): Int {
    val created =
      try {
        ServerSocket().apply {
          reuseAddress = true
          bind(InetSocketAddress(LOOPBACK, requested), BACKLOG)
        }
      } catch (error: IOException) {
        throw MeshFailure.bindFailed()
      }
    val bound = created.localPort
    val accepting = Thread({ acceptLoop(created) }, "noli-mesh-listener").apply { isDaemon = true }
    try {
      accepting.start()
    } catch (error: OutOfMemoryError) {
      // No thread to accept on (threads exhausted): the bind fails, and the port is let go.
      try {
        created.close()
      } catch (ignored: IOException) {
        // Closing anyway.
      }
      throw MeshFailure.bindFailed()
    }
    synchronized(lock) {
      server = created
      boundPort = bound
      lastPort = bound
    }
    return bound
  }

  /** Closes the listener. Its port reads 0 from now on; [lastBoundPort] keeps the one it had. */
  fun cancel() {
    val current =
      synchronized(lock) {
        boundPort = 0
        server.also { server = null }
      } ?: return
    try {
      current.close()
    } catch (ignored: IOException) {
      // Closing anyway.
    }
  }

  /** Closes and binds again on the same port; on failure, on a new one. */
  fun rebind(): Int {
    cancel()
    return restore()
  }

  /** Binds an unbound listener again: on the port it last had if it can, otherwise on a new one. */
  fun restore(): Int {
    val previous = synchronized(lock) { lastPort }
    if (previous != 0) {
      try {
        return bind(previous)
      } catch (ignored: MeshFailure) {
        // Taken meanwhile: a new port below.
      }
    }
    return try {
      bind(0)
    } catch (error: MeshFailure) {
      synchronized(lock) { boundPort = 0 }
      throw error
    }
  }

  /**
   * Accepts until the listener is closed. A failed accept on an open listener
   * (descriptors running out, say) is retried with a growing pause, so the
   * port, which this app keeps, never stops being served.
   */
  private fun acceptLoop(server: ServerSocket) {
    var pauseMs = 0L
    while (!server.isClosed) {
      val socket =
        try {
          server.accept()
        } catch (error: IOException) {
          if (server.isClosed) return
          pauseMs = (pauseMs * 2).coerceIn(MIN_PAUSE_MS, MAX_PAUSE_MS)
          try {
            Thread.sleep(pauseMs)
          } catch (interrupted: InterruptedException) {
            return
          }
          continue
        }
      pauseMs = 0
      try {
        accept(socket)
      } catch (error: RuntimeException) {
        // One connection's failure never stops the port being served: it is refused.
        closeQuietly(socket)
      }
    }
  }

  private fun closeQuietly(socket: Socket) {
    try {
      socket.close()
    } catch (ignored: IOException) {
      // Refused either way.
    }
  }

  private companion object {
    const val BACKLOG = 50
    const val MIN_PAUSE_MS = 10L
    const val MAX_PAUSE_MS = 1_000L
    val LOOPBACK: InetAddress = InetAddress.getByAddress("localhost", byteArrayOf(127, 0, 0, 1))
  }
}
