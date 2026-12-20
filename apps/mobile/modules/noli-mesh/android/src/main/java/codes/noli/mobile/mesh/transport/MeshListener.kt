package codes.noli.mobile.mesh.transport

import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * One paired machine's loopback listener on 127.0.0.1. It only accepts; what
 * happens to an accepted connection (refused at once, or bridged by a
 * [MeshForwarder]) is the transport's decision.
 *
 * It is bound once per process and kept bound, so the port cannot change
 * hands while the app runs: an Android process keeps its listeners in the
 * background. [rebind] exists for parity with iOS, where a resumed listener
 * may be dead; it keeps the same port (section 10.4) where it can, unless
 * another process has taken it.
 */
internal class MeshListener(
  val instanceId: String,
  private val accept: (Socket) -> Unit
) {
  private val lock = Any()
  private var server: ServerSocket? = null
  private var acceptor: Thread? = null

  /** Counted down when the current socket is cancelled: wakes its accept thread's retry pause. */
  private var cancelSignal: CountDownLatch? = null
  private var boundPort = 0

  /** The last port it was bound on, which [restore] asks for first. */
  private var lastPort = 0

  /** Tests only: run after each failed attempt at the same port in [restore]. */
  @Volatile internal var afterSamePortMissForTests: (() -> Unit)? = null

  val port: Int get() = synchronized(lock) { boundPort }

  /** The last port it was bound on, also while unbound. */
  val lastBoundPort: Int get() = synchronized(lock) { lastPort }

  /** Binds 127.0.0.1:[requested] (0 picks one) and starts accepting. */
  fun bind(requested: Int): Int {
    val created =
      try {
        ServerSocket()
      } catch (error: IOException) {
        throw MeshFailure.bindFailed()
      }
    try {
      created.reuseAddress = true
      created.bind(InetSocketAddress(LOOPBACK, requested), BACKLOG)
    } catch (error: IOException) {
      // The socket exists before the bind: a failed one is closed, not left to the collector.
      try {
        created.close()
      } catch (ignored: IOException) {
        // Failing anyway.
      }
      throw MeshFailure.bindFailed()
    }
    val bound = created.localPort
    val cancelled = CountDownLatch(1)
    val accepting =
      Thread({ acceptLoop(created, cancelled) }, "noli-mesh-listener").apply { isDaemon = true }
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
      acceptor = accepting
      cancelSignal = cancelled
      boundPort = bound
      lastPort = bound
    }
    return bound
  }

  /**
   * Closes the listener. Its port reads 0 from now on; [lastBoundPort] keeps the one it had.
   * Called from another thread, it waits up to [RELEASE_WAIT_MS] for the accept thread to exit,
   * since a blocked accept lets the port go only when it returns; [restore] covers any slack.
   */
  fun cancel() {
    val (current, accepting, cancelled) =
      synchronized(lock) {
        boundPort = 0
        val closing = server ?: return
        val stopping = Triple(closing, acceptor, cancelSignal)
        server = null
        acceptor = null
        cancelSignal = null
        stopping
      }
    try {
      current.close()
    } catch (ignored: IOException) {
      // Closing anyway.
    }
    // Wakes a retry pause, which holds no port, so it is not waited out. Not an interrupt: the
    // accept thread may be closing a forwarder, which waits and must not be interrupted.
    cancelled?.countDown()
    if (accepting != null && accepting !== Thread.currentThread()) {
      try {
        accepting.join(RELEASE_WAIT_MS)
      } catch (interrupted: InterruptedException) {
        Thread.currentThread().interrupt()
      }
    }
  }

  /** Closes and binds again on the same port; on failure, on a new one. */
  fun rebind(): Int {
    cancel()
    return restore()
  }

  /**
   * Binds an unbound listener again: on the port it last had if it can, tried a few times while
   * the system lets the old socket go, otherwise on a new one. Interrupted meanwhile, it gives up
   * rather than move: it stays unbound, for the next bind to restore.
   */
  fun restore(): Int {
    val previous = synchronized(lock) { lastPort }
    var tries = if (previous != 0) SAME_PORT_TRIES else 0
    while (tries > 0) {
      tries -= 1
      try {
        return bind(previous)
      } catch (ignored: MeshFailure) {
        // Not free yet, or taken meanwhile: tried again, then a new port below.
        afterSamePortMissForTests?.invoke()
        if (tries == 0) break
        try {
          Thread.sleep(SAME_PORT_PAUSE_MS)
        } catch (interrupted: InterruptedException) {
          Thread.currentThread().interrupt()
          synchronized(lock) { boundPort = 0 }
          throw MeshFailure.bindFailed()
        }
      }
    }
    // Interrupted on the last try, or before: given up, as an interrupted pause gives up.
    if (Thread.currentThread().isInterrupted) {
      synchronized(lock) { boundPort = 0 }
      throw MeshFailure.bindFailed()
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
  private fun acceptLoop(server: ServerSocket, cancelled: CountDownLatch) {
    var pauseMs = 0L
    while (!server.isClosed) {
      val socket =
        try {
          server.accept()
        } catch (error: IOException) {
          if (server.isClosed) return
          pauseMs = (pauseMs * 2).coerceIn(MIN_PAUSE_MS, MAX_PAUSE_MS)
          try {
            // Waited out unless the listener is cancelled meanwhile.
            if (cancelled.await(pauseMs, TimeUnit.MILLISECONDS)) return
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

    /** How long [cancel] waits for the accept thread to let the port go. */
    const val RELEASE_WAIT_MS = 500L

    /** [restore] asks for the same port this many times, this far apart, before taking a new one. */
    const val SAME_PORT_TRIES = 5
    const val SAME_PORT_PAUSE_MS = 20L
    val LOOPBACK: InetAddress = InetAddress.getByAddress("localhost", byteArrayOf(127, 0, 0, 1))
  }
}
