package codes.noli.mobile.mesh.transport

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The fd ↔ TCP forwarder, through a forwarding listener: bytes, partial
 * writes, backpressure, EOF in each direction, cancellation and stream
 * ownership (S2, the module half).
 */
class ForwarderTest {
  private val transports = ArrayList<MeshTransport>()

  private fun forwarding(
    dialer: FakeDialer,
    events: (MeshMachineEvent) -> Unit = {}
  ) = forwardingTransport(dialer, events = events).also { transports += it }

  @After fun tearDown() = transports.forEach { it.shutdown() }

  private fun port(transport: MeshTransport) = transport.listeners().first().port

  @Test fun bytesCrossBothWaysWithPartialWrites() {
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    val up = randomBytes(6 * 1024 * 1024)
    val down = randomBytes(6 * 1024 * 1024)
    var received = ByteArray(0)
    val machineSaw = CountDownLatch(1)
    dialer.serve = { peer ->
      // Both directions at once: neither side may wait for the other to finish.
      val writer = Thread { peer.write(down) }.apply { start() }
      received = peer.read(up.size)
      writer.join()
      machineSaw.countDown()
      peer.readToEnd()
      peer.close()
    }
    connectLoopback(port(transport)).use { client ->
      val sender = Thread { client.getOutputStream().write(up) }.apply { start() }
      val back = client.readExactly(down.size)
      assertTrue(machineSaw.await(20, TimeUnit.SECONDS))
      sender.join()
      assertArrayEquals("the bytes from the machine arrive intact and in order", down, back)
      assertArrayEquals("the bytes to the machine arrive intact and in order", up, received)
    }
    assertEquals("one forwarded dial per connection", 1, dialer.dials.count { it.forwarded })
  }

  @Test fun aClientThatStopsReadingStopsTheMachine() {
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    val ready = CountDownLatch(1)
    var peer: Peer? = null
    dialer.serve = {
      peer = it
      ready.countDown()
    }
    connectLoopback(port(transport)).use { client ->
      client.getOutputStream().write("hello".toByteArray())
      assertTrue(ready.await(5, TimeUnit.SECONDS))
      val machine = peer!!
      assertArrayEquals("hello".toByteArray(), machine.read(5))
      // The machine writes without the client reading: its writes must stall well before 64 MiB.
      val (written, stalled) = fillUntilStalled(machine)
      assertTrue("the forwarder must not buffer without bound", stalled)
      assertTrue("$written bytes were taken", written < 32 * 1024 * 1024)
      // Once the client reads, everything arrives.
      assertEquals(written, client.readExactly(written).size)
      machine.close()
    }
  }

  @Test fun aMachineThatStopsReadingStopsTheClient() {
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    val ready = CountDownLatch(1)
    var peer: Peer? = null
    dialer.serve = {
      peer = it
      ready.countDown()
    }
    connectLoopback(port(transport)).use { client ->
      // Written on the writer thread, read on this one.
      val written = java.util.concurrent.atomic.AtomicInteger(0)
      val writer =
        Thread {
          val block = ByteArray(64 * 1024) { 9 }
          try {
            while (written.get() < 64 * 1024 * 1024) {
              client.getOutputStream().write(block)
              written.addAndGet(block.size)
            }
          } catch (ignored: java.io.IOException) {
            // Closed by the test.
          }
        }.apply {
          isDaemon = true
          start()
        }
      assertTrue(ready.await(5, TimeUnit.SECONDS))
      // The client's writes stall: the forwarder holds at most a chunk.
      var last = -1
      assertTrue(
        "the client's writes never stalled",
        eventually(10_000) {
          val now = written.get()
          val stalled = now == last && now > 0
          last = now
          Thread.sleep(500)
          stalled
        },
      )
      assertTrue(writer.isAlive)
      val taken = written.get()
      assertTrue("$taken bytes were taken", taken < 32 * 1024 * 1024)
      // Everything written so far reaches the machine once it reads.
      val got = peer!!.read(taken)
      assertEquals(taken, got.size)
      peer!!.close()
    }
  }

  @Test fun aClientHalfCloseKeepsTheMeshStreamUntilItEnds() {
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    val sawNoEof = CountDownLatch(1)
    dialer.serve = { peer ->
      assertArrayEquals("request".toByteArray(), peer.read(7))
      // The client half-closed; a Mesh stream carries no half-close, so nothing ends here.
      assertNull(
        "the forwarder must not shut the stream down",
        peer.readToEnd(timeoutMs = 300)
      )
      sawNoEof.countDown()
      peer.write("response".toByteArray())
      peer.close()
    }
    connectLoopback(port(transport)).use { client ->
      client.getOutputStream().write("request".toByteArray())
      client.shutdownOutput()
      assertEquals("response", String(client.readToEnd()!!))
      assertTrue(sawNoEof.await(5, TimeUnit.SECONDS))
    }
    assertTrue(eventually { transport.openConnections(MACHINE_A) == 0 })
  }

  @Test fun anAnswerBeforeTheWholeUploadStillReachesTheClient() {
    val dialer = FakeDialer()
    val broken = CountDownLatch(1)
    dialer.brokenPipe = broken
    val transport = forwarding(dialer)
    val answer = "HTTP/1.1 413 Content Too Large\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
    dialer.serve = { peer ->
      // The machine reads the request's start, stops taking the upload, and answers only once the
      // forwarder's next write has failed: closing then would lose the answer.
      peer.read(1024)
      broken.countDown()
      // A write already under way may be waiting on full buffers, the machine having stopped
      // reading: what reaches the machine from here is drained, so that write ends and the next
      // one is the one that fails.
      val drain =
        Thread {
          try {
            while (peer.read(64 * 1024).isNotEmpty()) continue
          } catch (ignored: java.io.IOException) {
            // The machine closed its end.
          }
        }.apply {
          isDaemon = true
          start()
        }
      assertTrue(peer.stream.pipeBroke.await(10, TimeUnit.SECONDS))
      // Time for a forwarder that closes on the failed write to do so.
      Thread.sleep(200)
      peer.write(answer.toByteArray())
      // The answer ends with a FIN, not the reset that closing over unread upload would send: the
      // machine drains on until the forwarder lets go of the stream, then closes.
      peer.channel.shutdownOutput()
      drain.join(5_000)
      peer.close()
    }
    lateinit var sender: Thread
    connectLoopback(port(transport)).use { client ->
      // The client sends until its connection closes: however far the upload had got when the
      // machine stopped reading, a write still comes after.
      sender =
        Thread {
          val chunk = randomBytes(64 * 1024)
          try {
            while (true) client.getOutputStream().write(chunk)
          } catch (ignored: java.io.IOException) {
            // The connection closed.
          }
        }.apply {
          isDaemon = true
          start()
        }
      assertEquals(answer, String(client.readToEnd()!!))
    }
    sender.join(10_000)
    assertFalse(sender.isAlive)
    assertTrue(eventually { transport.openConnections(MACHINE_A) == 0 })
    assertTrue(eventually { dialer.dials.single { it.forwarded }.stream.closes.get() == 1 })
  }

  @Test fun anAnswerThatEndsTheStreamMidUploadReachesTheClient() {
    // The machine answers and closes at once, while the client is still sending: the stream's
    // end may come before any write fails. The client still reads the answer, not a reset.
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    val answer = "HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
    dialer.serve = { peer ->
      peer.read(1024)
      peer.write(answer.toByteArray())
      peer.close()
    }
    repeat(5) {
      connectLoopback(port(transport)).use { client ->
        Thread {
          try {
            client.getOutputStream().write(randomBytes(4 * 1024 * 1024))
          } catch (ignored: java.io.IOException) {
            // The forwarder closed before the client sent it all.
          }
        }.apply {
          isDaemon = true
          start()
        }
        assertEquals(answer, String(client.readToEnd()!!))
      }
    }
    assertTrue(eventually { transport.openConnections(MACHINE_A) == 0 })
  }

  @Test fun theMeshStreamEndingClosesTheClient() {
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    dialer.serve = { peer ->
      peer.read(2)
      peer.write("bye".toByteArray())
      peer.close()
    }
    connectLoopback(port(transport)).use { client ->
      client.getOutputStream().write("hi".toByteArray())
      assertEquals(
        "what was read reaches the client before its EOF",
        "bye",
        String(client.readToEnd()!!)
      )
    }
    assertTrue(eventually { transport.openConnections(MACHINE_A) == 0 })
    assertTrue(eventually { dialer.dials.last().stream.closes.get() == 1 })
  }

  @Test fun aConnectionThatAsksNothingClosesAtOnce() {
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    val ended = CountDownLatch(1)
    dialer.serve = { peer ->
      assertNotNull(peer.readToEnd())
      peer.close()
      ended.countDown()
    }
    connectLoopback(port(transport)).use { client ->
      client.shutdownOutput()
      assertTrue("the machine's stream ends", ended.await(5, TimeUnit.SECONDS))
      assertNotNull(client.readToEnd())
    }
  }

  @Test fun everyStreamClosesExactlyOnce() {
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    dialer.serve = { peer ->
      peer.read(4)
      peer.write("pong".toByteArray())
      peer.close()
    }
    val before = openDescriptors()
    repeat(40) {
      connectLoopback(port(transport)).use { client ->
        client.getOutputStream().write("ping".toByteArray())
        assertEquals("pong", String(client.readToEnd()!!))
      }
    }
    assertTrue(eventually { transport.openConnections(MACHINE_A) == 0 })
    val forwarded = dialer.dials.filter { it.forwarded }
    assertEquals(40, forwarded.size)
    assertTrue(eventually { forwarded.all { it.stream.closes.get() == 1 } })
    assertTrue("descriptors leaked", eventually { openDescriptors() <= before })
  }

  @Test fun backgroundClosesBridgedConnectionsAndTheirStreams() {
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    val ready = CountDownLatch(1)
    val ended = CountDownLatch(1)
    dialer.serve = { peer ->
      peer.read(1)
      ready.countDown()
      assertNotNull(peer.readToEnd())
      peer.close()
      ended.countDown()
    }
    connectLoopback(port(transport)).use { client ->
      client.getOutputStream().write(1)
      assertTrue(ready.await(5, TimeUnit.SECONDS))
      assertEquals(1, transport.openConnections(MACHINE_A))
      transport.enterBackground()
      assertTrue("the machine's stream ends", ended.await(5, TimeUnit.SECONDS))
      assertNotNull("the client is closed", client.readToEnd())
    }
    assertEquals(0, transport.openConnections(MACHINE_A))
    assertEquals(MeshListenerMode.REFUSING, transport.listeners().first().mode)
    assertTrue(eventually { dialer.dials.last().stream.closes.get() == 1 })
  }

  @Test fun aDialThatCompletesLateIsClosed() {
    val dialer = FakeDialer()
    val transport = forwarding(dialer)
    dialer.hold(MACHINE_A)
    val ended = CountDownLatch(1)
    dialer.serve = { peer ->
      assertNotNull("a stream from an older epoch is closed", peer.readToEnd())
      peer.close()
      ended.countDown()
    }
    connectLoopback(port(transport)).use { client ->
      client.getOutputStream().write(1)
      // The dial has begun (it waits at the gate) before the app goes to the background.
      assertTrue(eventually { dialer.waiting.get() == 1 })
      transport.enterBackground()
      dialer.release(MACHINE_A)
      assertTrue(ended.await(5, TimeUnit.SECONDS))
      assertNotNull(client.readToEnd())
    }
    assertTrue(eventually { transport.inFlight(MACHINE_A) == 0 })
    assertEquals(1, dialer.dials.last().stream.closes.get())
  }

  @Test fun aDeniedDialAnswers403AndStopsForwarding() {
    val dialer = FakeDialer()
    val events = java.util.Collections.synchronizedList(ArrayList<MeshMachineEvent>())
    val transport = forwarding(dialer) { events += it }
    dialer.fail(MACHINE_A, MeshFailure.denied())
    connectLoopback(port(transport)).use { client ->
      // As a real client does: the request goes out first, and the 403 still arrives.
      client.getOutputStream().write(
        "GET /api/orchestration HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".toByteArray()
      )
      val reply = String(client.readToEnd()!!)
      assertTrue(reply, reply.startsWith("HTTP/1.1 403 Forbidden\r\n"))
      assertTrue(reply.endsWith(MeshFailure.denied().message!!))
    }
    assertTrue(eventually { transport.listeners().first().mode == MeshListenerMode.REFUSING })
    assertEquals(listOf("denied"), events.map { it.reason })
    // It stays refusing: a new grant is needed before it may forward again.
    val refused = runCatching { transport.setForwarding(MACHINE_A, true) }
    assertEquals("no_guard", refused.failureCode)
    assertFalse(transport.listeners().first().mode == MeshListenerMode.FORWARDING)
  }

  /**
   * A forwarder on a loopback pair, bridged to a stream whose machine stops reading once
   * [stopReading] is counted down: from then on every write to it fails.
   */
  private fun stalledForwarder(
    stalledMs: Long,
    stopReading: CountDownLatch
  ): Triple<java.net.Socket, MeshForwarder, java.nio.channels.SocketChannel> {
    val server = java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())
    val client = connectLoopback(server.localPort)
    val accepted = server.accept()
    server.close()
    val (near, far) = streamPair()
    val forwarder = MeshForwarder(accepted, stalledMs) {}
    forwarder.attach(ChannelStream(near, stopReading))
    return Triple(client, forwarder, far)
  }

  @Test fun aMachineThatStopsReadingAndNeverEndsIsClosedAfterItsTime() {
    val (client, forwarder, machine) = stalledForwarder(300, CountDownLatch(0))
    client.use {
      // The client keeps sending; the machine neither reads it nor ends its side.
      it.getOutputStream().write(randomBytes(64 * 1024))
      assertTrue(eventually(timeoutMs = 5_000) { forwarder.isClosed })
      assertTrue(eventually { forwarder.streamClosed })
    }
    machine.close()
  }

  @Test fun anAnswerFromAMachineThatRefusedEvenTheFirstBytesReachesTheClient() {
    val (client, forwarder, machine) = stalledForwarder(1_000, CountDownLatch(0))
    val answer = "HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n".toByteArray()
    client.use {
      // Not one byte of the request is taken; the client is done, and the machine answers.
      it.getOutputStream().write(randomBytes(1024))
      it.shutdownOutput()
      Thread.sleep(100)
      machine.write(ByteBuffer.wrap(answer))
      machine.close()
      assertArrayEquals(answer, it.readToEnd())
    }
    assertTrue(eventually { forwarder.isClosed })
  }

  @Test fun anInterruptedPumpStillReleasesTheStream() {
    val stopReading = CountDownLatch(1)
    val (client, forwarder, machine) = stalledForwarder(60_000, stopReading)
    client.use {
      it.getOutputStream().write(randomBytes(1024))
      machine.read(ByteBuffer.allocate(1024))
      stopReading.countDown()
      it.getOutputStream().write(randomBytes(64 * 1024))
      it.shutdownOutput()
      // The up pump now waits for the stream's end; something interrupts it.
      val up = eventually {
        Thread.getAllStackTraces().keys.any { thread ->
          thread.name == "noli-mesh-forward-up" && thread.state == Thread.State.TIMED_WAITING
        }
      }
      assertTrue(up)
      Thread.getAllStackTraces().keys.filter { it.name == "noli-mesh-forward-up" }
        .forEach { it.interrupt() }
      assertTrue(eventually { forwarder.isClosed })
      assertTrue(eventually { forwarder.streamClosed })
    }
    machine.close()
  }

  @Test fun aMachineStillAnsweringAfterItStoppedReadingKeepsTheConnection() {
    val stopReading = CountDownLatch(1)
    val (client, forwarder, machine) = stalledForwarder(1_000, stopReading)
    val answer = randomBytes(8 * 1024)
    client.use {
      it.getOutputStream().write(randomBytes(1024))
      machine.read(ByteBuffer.allocate(1024))
      stopReading.countDown()
      // The upload is refused from here on, and the client is done.
      it.getOutputStream().write(randomBytes(64 * 1024))
      it.shutdownOutput()
      // The machine answers slowly, for longer than its time without progress, then ends: a
      // part every 150 ms, well within the second it has between parts.
      val answering =
        Thread {
          for (part in 0 until 8) {
            machine.write(ByteBuffer.wrap(answer, part * 1024, 1024))
            Thread.sleep(150)
          }
          machine.close()
        }.apply { start() }
      assertArrayEquals(answer, it.readToEnd())
      answering.join()
    }
    assertTrue(eventually { forwarder.isClosed })
  }

  @Test fun aClientThatFinishesWhileTheMachineStallsIsClosedAfterItsTime() {
    val stopReading = CountDownLatch(1)
    val (client, forwarder, machine) = stalledForwarder(300, stopReading)
    client.use {
      // The machine takes the request's start, then stops reading and never ends its side.
      it.getOutputStream().write(randomBytes(1024))
      machine.read(ByteBuffer.allocate(1024))
      stopReading.countDown()
      it.getOutputStream().write(randomBytes(64 * 1024))
      // The client is done and waits for an answer that never comes.
      it.shutdownOutput()
      assertTrue(eventually(timeoutMs = 5_000) { forwarder.isClosed })
      assertTrue(eventually { forwarder.streamClosed })
    }
    machine.close()
  }

  @Test fun aCloseWhoseStreamShutdownFailsStillFinishes() {
    val server = java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())
    val client = connectLoopback(server.localPort)
    val accepted = server.accept()
    server.close()
    val closed = CountDownLatch(1)
    val readsEnd = CountDownLatch(1)
    val forwarder = MeshForwarder(accepted) { closed.countDown() }
    forwarder.attach(
      object : MeshStream {
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
          readsEnd.await(5, TimeUnit.SECONDS)
          return -1
        }

        override fun write(buffer: ByteArray, offset: Int, length: Int) = Unit

        override fun shutdown() = throw IllegalStateException("the descriptor is gone")

        override fun close() = Unit
      }
    )
    try {
      // Shutting the stream down throws: the close still finishes, the transport hears of it,
      // and the client's connection is closed.
      runCatching { forwarder.close() }
      assertTrue(closed.await(5, TimeUnit.SECONDS))
      assertTrue("the client's connection is closed", accepted.isClosed)
      // A second close returns at once rather than waiting on one that never finished.
      val second = Thread { forwarder.close() }.apply {
        isDaemon = true
        start()
      }
      second.join(5_000)
      assertFalse(second.isAlive)
    } finally {
      // Its read is waiting: let go.
      readsEnd.countDown()
      accepted.close()
      client.close()
    }
    assertTrue(eventually { forwarder.streamClosed })
  }

  private fun openDescriptors(): Int = File("/proc/self/fd").list()?.size ?: 0

  /** Writes non-blocking until the machine's end stays unwritable for a second. */
  private fun fillUntilStalled(peer: Peer): Pair<Int, Boolean> {
    val channel = peer.channel
    channel.configureBlocking(false)
    val selector = java.nio.channels.Selector.open()
    try {
      channel.register(selector, java.nio.channels.SelectionKey.OP_WRITE)
      val block = ByteBuffer.wrap(ByteArray(64 * 1024) { 7 })
      var written = 0
      while (written < 64 * 1024 * 1024) {
        block.clear()
        val count = channel.write(block)
        if (count > 0) {
          written += count
          continue
        }
        selector.selectedKeys().clear()
        if (selector.select(1_000) == 0) return written to true
      }
      return written to false
    } finally {
      selector.close()
      channel.configureBlocking(true)
    }
  }
}
