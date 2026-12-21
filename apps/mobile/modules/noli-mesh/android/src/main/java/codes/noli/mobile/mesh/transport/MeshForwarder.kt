package codes.noli.mobile.mesh.transport

import java.io.IOException
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Bridges one accepted loopback connection to one forwarded Mesh stream.
 *
 * The connection is accepted first and nothing is read from it until the
 * dial produced a stream, so nothing is buffered without somewhere to send
 * it. Then two pump threads copy one 32 KiB chunk at a time with blocking
 * writes, which is the backpressure: a side that stops reading stops the
 * other side's reads.
 *
 * Half-close: a Mesh stream carries none (noli_mesh.h), and a shutdown of the
 * stream would end it whole. So when the TCP side half-closes, the forwarder
 * stops reading it and keeps reading the stream until that ends, then closes
 * both. A connection that ends before it sent a byte asked for nothing, so it
 * is closed at once. When the stream ends first, what was read reaches TCP,
 * then TCP gets its FIN and both close.
 *
 * A machine may answer before it read the whole upload (a 401, a 413) and
 * stop reading. A write to the stream then fails, so the forwarder stops
 * sending but keeps reading the client, discarding what it sends, so a client
 * that goes away is still noticed; the stream is read until it ends, so the
 * answer reaches TCP. A machine that stopped reading has [stalledMs] from its
 * last progress to end its side: one that never does would hold the
 * connection and a pump thread, while one still answering keeps it.
 *
 * When the stream ends, TCP gets its FIN, and the forwarder waits briefly
 * for the client to finish before closing: closing over bytes the client is
 * still sending would reset the connection and could lose the answer.
 *
 * The stream is owned from [attach] on and closed exactly once, after both
 * pumps stopped using it: [close] first shuts it down, which wakes them.
 */
class MeshForwarder(
  val socket: Socket,
  private val stalledMs: Long = STALLED_MS,
  private val onClose: (MeshForwarder) -> Unit
) {
  private val lock = Any()
  private var stream: MeshStream? = null
  private var closing = false
  private val closed = AtomicBoolean(false)
  private val pumps = AtomicInteger(0)
  private val streamReleased = AtomicBoolean(false)
  private val closeDone = CountDownLatch(1)
  private var bytesToMesh = 0L

  /** Counted down once the up pump stopped reading the client. */
  private val clientDone = CountDownLatch(1)

  /** Counted down once the down pump stopped reading the stream. */
  private val streamDone = CountDownLatch(1)

  /**
   * When the down pump last carried bytes to the client ([System.nanoTime], whose origin may be
   * anywhere): from the start, so it is never later than an upload that stopped after.
   */
  @Volatile private var answeredAt = System.nanoTime()

  val isClosed: Boolean get() = closed.get()

  /** Whether the stream it was handed has been closed (tests). */
  val streamClosed: Boolean get() = streamReleased.get()

  /** Hands over the dialled stream and starts both pumps; closes it instead if the forwarder closed. */
  fun attach(dialled: MeshStream) {
    val adopted =
      synchronized(lock) {
        if (closing) {
          false
        } else {
          stream = dialled
          pumps.set(2)
          true
        }
      }
    if (!adopted) {
      dialled.close()
      streamReleased.set(true)
      return
    }
    start("noli-mesh-forward-up") { pumpUp(dialled) }
    start("noli-mesh-forward-down") { pumpDown(dialled) }
  }

  /**
   * The dial failed. A refusal by the machine is answered in HTTP, as the
   * desktop does, so whoever opened the port reads why.
   */
  fun reject(denied: Boolean) {
    if (denied && synchronized(lock) { !closing }) {
      val text = MeshFailure.denied().message.orEmpty()
      val body = text.toByteArray(Charsets.UTF_8)
      val reply =
        "HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain; charset=utf-8\r\n" +
          "content-length: ${body.size}\r\nconnection: close\r\n\r\n"
      try {
        socket.getOutputStream().apply {
          write(reply.toByteArray(Charsets.US_ASCII) + body)
          flush()
        }
        socket.shutdownOutput()
        drain()
      } catch (ignored: IOException) {
        // The opener went away; nothing to tell.
      }
    }
    close()
  }

  /**
   * After the 403: reads what the client sent until it closes, briefly, so
   * closing with its request unread does not reset the connection and
   * discard the answer before the client read it.
   */
  private fun drain() {
    socket.soTimeout = DRAIN_MS
    val input = socket.getInputStream()
    val buffer = ByteArray(CHUNK)
    val deadline = System.nanoTime() + DRAIN_MS * 1_000_000L
    try {
      while (System.nanoTime() - deadline < 0 && input.read(buffer) >= 0) {
        // Discarded.
      }
    } catch (ignored: java.net.SocketTimeoutException) {
      // It kept the connection open: close it anyway.
    }
  }

  /** Ends both sides at once; safe from any thread and more than once. */
  fun close() {
    val current =
      synchronized(lock) {
        if (closing) {
          null
        } else {
          closing = true
          stream ?: NO_STREAM
        }
      }
    if (current == null) {
      // Another thread is closing it: return only once that close has finished,
      // so a caller never goes on while this connection can still move a byte. Not cut short by
      // an interrupt: the last pump to stop still has the stream to release after this.
      awaitUninterruptibly(closeDone)
      return
    }
    try {
      closed.set(true)
      // Wake both pumps: a read on either side ends, a write fails. The socket closes even if
      // the stream's shutdown fails, so the client is never left connected to nothing.
      try {
        if (current !== NO_STREAM) current.shutdown()
      } finally {
        closeQuietly(socket)
      }
      if (current === NO_STREAM) streamReleased.set(true)
    } finally {
      // Whatever failed above, no other closer waits forever, and the transport lets go of it.
      closeDone.countDown()
      onClose(this)
    }
  }

  // --- Pumps -----------------------------------------------------------

  /** TCP → Mesh. */
  private fun pumpUp(mesh: MeshStream) {
    try {
      pumpUpUntilDone(mesh)
    } finally {
      clientDone.countDown()
    }
  }

  private fun pumpUpUntilDone(mesh: MeshStream) {
    val input =
      try {
        socket.getInputStream()
      } catch (error: IOException) {
        close()
        return
      }
    val buffer = ByteArray(CHUNK)
    // Set once the stream stopped taking the upload: what the client sends from then on is
    // discarded, and the machine has [stalledMs] from its last progress to end its side.
    var uploadStopped = false
    var stoppedAt = 0L
    fun nanosLeft(): Long {
      val answered = answeredAt
      // Compared by difference: nanoTime may be negative, and wraps.
      val since = if (answered - stoppedAt > 0L) answered else stoppedAt
      return since + TimeUnit.MILLISECONDS.toNanos(stalledMs) - System.nanoTime()
    }

    // Out of time: closed, unless the stream ended meanwhile (the down pump closes, once the client
    // had its moment to finish: closing over it would reset the connection).
    fun stalled() {
      if (streamDone.count != 0L) close()
    }
    while (true) {
      if (uploadStopped) {
        val left = TimeUnit.NANOSECONDS.toMillis(nanosLeft())
        if (left <= 0) return stalled()
        try {
          socket.soTimeout = left.coerceIn(1L, Int.MAX_VALUE.toLong()).toInt()
        } catch (error: IOException) {
          return close()
        }
      }
      val count =
        try {
          input.read(buffer)
        } catch (error: java.net.SocketTimeoutException) {
          // Asked again above: the machine may have answered meanwhile, which gives it longer.
          continue
        } catch (error: IOException) {
          close()
          return
        }
      if (count < 0) {
        // Half-close is not carried: keep reading the Mesh stream until it ends, unless the
        // connection never asked for anything (a machine that refused even its first bytes was
        // asked), or the machine stopped reading and makes no progress ending it.
        if (!uploadStopped && synchronized(lock) { bytesToMesh } == 0L) return close()
        if (uploadStopped) {
          try {
            while (!streamDone.await(nanosLeft().coerceAtLeast(0L), TimeUnit.NANOSECONDS)) {
              if (nanosLeft() <= 0) return stalled()
            }
          } catch (interrupted: InterruptedException) {
            Thread.currentThread().interrupt()
            close()
          }
        }
        return
      }
      if (count == 0 || uploadStopped) continue
      try {
        mesh.write(buffer, 0, count)
      } catch (error: IOException) {
        // The machine stopped reading, perhaps having answered already: stop sending, and let
        // the down pump carry its answer to the end. A close woke the down pump too.
        uploadStopped = true
        stoppedAt = System.nanoTime()
        continue
      }
      synchronized(lock) { bytesToMesh += count }
    }
  }

  /** Mesh → TCP. */
  private fun pumpDown(mesh: MeshStream) {
    val buffer = ByteArray(CHUNK)
    try {
      val output = socket.getOutputStream()
      while (true) {
        val count = mesh.read(buffer, 0, buffer.size)
        if (count < 0) {
          streamDone.countDown()
          // Everything read so far was written: TCP gets its FIN, then both close.
          output.flush()
          socket.shutdownOutput()
          // Briefly, the client finishes first: closing over bytes it still sends would reset
          // the connection and could lose the answer before it was read.
          try {
            clientDone.await(DRAIN_MS.toLong(), TimeUnit.MILLISECONDS)
          } catch (interrupted: InterruptedException) {
            Thread.currentThread().interrupt()
          }
          break
        }
        if (count > 0) {
          output.write(buffer, 0, count)
          answeredAt = System.nanoTime()
        }
      }
    } catch (error: IOException) {
      // Either side failed or close() woke this pump.
    } finally {
      streamDone.countDown()
    }
    close()
  }

  private fun start(
    name: String,
    pump: () -> Unit
  ) {
    val thread =
      Thread({
        try {
          pump()
        } finally {
          pumpStopped()
        }
      }, name).apply { isDaemon = true }
    try {
      thread.start()
    } catch (error: OutOfMemoryError) {
      // No thread for this pump (threads exhausted): the connection closes, and the pump that
      // never ran counts as stopped, so the last one to stop still releases the stream.
      close()
      pumpStopped()
    }
  }

  /** The last pump to stop releases the stream: nothing uses its descriptor any more. */
  private fun pumpStopped() {
    if (pumps.decrementAndGet() != 0) return
    close()
    val released = synchronized(lock) { stream.also { stream = null } }
    released?.close()
    streamReleased.set(true)
  }

  private companion object {
    const val CHUNK = 32 * 1024
    const val DRAIN_MS = 500

    /** How long a machine that stopped reading the upload has to end its answer. */
    const val STALLED_MS = 10_000L

    /** Stands for "no stream attached yet" in [close]. */
    val NO_STREAM: MeshStream =
      object : MeshStream {
        override fun read(
          buffer: ByteArray,
          offset: Int,
          length: Int
        ) = -1

        override fun write(
          buffer: ByteArray,
          offset: Int,
          length: Int
        ) = Unit

        override fun shutdown() = Unit

        override fun close() = Unit
      }

    /** Waits for [latch] whatever interrupts come meanwhile, and keeps the interrupt for after. */
    fun awaitUninterruptibly(latch: CountDownLatch) {
      var interrupted = false
      while (true) {
        try {
          latch.await()
          break
        } catch (error: InterruptedException) {
          interrupted = true
        }
      }
      if (interrupted) Thread.currentThread().interrupt()
    }

    fun closeQuietly(socket: Socket) {
      try {
        socket.close()
      } catch (ignored: IOException) {
        // Closing anyway.
      }
    }
  }
}
