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

  val port: Int get() = synchronized(lock) { boundPort }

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
    synchronized(lock) {
      server = created
      boundPort = bound
    }
    Thread({ acceptLoop(created) }, "noli-mesh-listener").apply {
      isDaemon = true
      start()
    }
    return bound
  }

  fun cancel() {
    val current = synchronized(lock) { server.also { server = null } } ?: return
    try {
      current.close()
    } catch (ignored: IOException) {
      // Closing anyway.
    }
  }

  /** Closes and binds again on the same port; on failure, on a new one. */
  fun rebind(): Int {
    val previous = port
    cancel()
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

  private fun acceptLoop(server: ServerSocket) {
    while (!server.isClosed) {
      val socket =
        try {
          server.accept()
        } catch (error: IOException) {
          return
        }
      accept(socket)
    }
  }

  private companion object {
    const val BACKLOG = 50
    val LOOPBACK: InetAddress = InetAddress.getByAddress("localhost", byteArrayOf(127, 0, 0, 1))
  }
}
