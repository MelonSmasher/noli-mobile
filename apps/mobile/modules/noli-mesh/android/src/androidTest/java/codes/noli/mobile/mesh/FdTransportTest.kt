package codes.noli.mobile.mesh

import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import androidx.test.ext.junit.runners.AndroidJUnit4
import codes.noli.mobile.mesh.transport.MeshDialer
import codes.noli.mobile.mesh.transport.MeshExchangeRequest
import codes.noli.mobile.mesh.transport.MeshListenerMode
import codes.noli.mobile.mesh.transport.MeshStream
import codes.noli.mobile.mesh.transport.MeshTransport
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.Socket
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.random.Random

/**
 * The transport on Android itself, with real kernel descriptors: each dial
 * is an AF_UNIX socketpair as Mesh Core hands out, adopted by [FdMeshStream]
 * exactly as the runtime adopts the library's. The JVM tests (src/test)
 * cover the rules in depth; these prove the descriptor handling where it runs.
 */
@RunWith(AndroidJUnit4::class)
class FdTransportTest {
  private val machine = "e".repeat(64)
  private val transports = ArrayList<MeshTransport>()

  @After
  fun tearDown() = transports.forEach { it.shutdown() }

  /** The machine's end of one dial. */
  private class Peer(
    val forwarded: Boolean,
    val end: ParcelFileDescriptor
  ) {
    fun write(bytes: ByteArray) {
      var offset = 0
      while (offset <
        bytes.size
      ) {
        offset += Os.write(end.fileDescriptor, bytes, offset, bytes.size - offset)
      }
    }

    fun read(count: Int): ByteArray {
      val out = java.io.ByteArrayOutputStream()
      val buffer = ByteArray(64 * 1024)
      while (out.size() < count) {
        val read = Os.read(
          end.fileDescriptor,
          buffer,
          0,
          minOf(
            buffer.size,
            count - out.size()
          )
        )
        if (read <= 0) break
        out.write(buffer, 0, read)
      }
      return out.toByteArray()
    }

    /** Whether the stream ends (EOF) within [ms]; nothing else arrives meanwhile in these tests. */
    fun endsWithin(ms: Int): Boolean {
      val poll = StructPollfd().apply {
        fd = end.fileDescriptor
        events = OsConstants.POLLIN.toShort()
      }
      val deadline = System.nanoTime() + ms * 1_000_000L
      while (true) {
        val left = ((deadline - System.nanoTime()) / 1_000_000L).toInt()
        if (left <= 0) return false
        if (Os.poll(arrayOf(poll), left) > 0) {
          return Os.read(end.fileDescriptor, ByteArray(1), 0, 1) == 0
        }
      }
    }

    fun close() = end.close()
  }

  private class FdDialer : MeshDialer {
    val peers: MutableList<Peer> = Collections.synchronizedList(ArrayList())
    val handed: MutableList<Int> = Collections.synchronizedList(ArrayList())

    @Volatile var serve: ((Peer) -> Unit)? = null

    override val forwardedDialAvailable = true

    override fun dial(
      instanceId: String,
      forwarded: Boolean
    ): MeshStream {
      val (mine, theirs) = ParcelFileDescriptor.createSocketPair()
      val peer = Peer(forwarded, theirs)
      peers += peer
      serve?.let { handler -> Thread { handler(peer) }.start() }
      val fd = mine.detachFd()
      handed += fd
      return FdMeshStream(fd)
    }

    override fun waitReady(
      instanceId: String,
      timeoutMs: Int
    ) = Unit
  }

  private fun answer(
    peer: Peer,
    response: String
  ) {
    val head = java.io.ByteArrayOutputStream()
    val one = ByteArray(1)
    while (!head.toByteArray().let {
        it.size >= 4 &&
          String(it, it.size - 4, 4, Charsets.ISO_8859_1) == "\r\n\r\n"
      }
    ) {
      if (Os.read(peer.end.fileDescriptor, one, 0, 1) <= 0) break
      head.write(one[0].toInt())
    }
    peer.write(response.toByteArray())
    peer.close()
  }

  private fun forwarding(dialer: FdDialer): MeshTransport {
    val transport = MeshTransport(dialer) {}
    transports += transport
    transport.bind(machine)
    val body = """{"bearerToken":"t","protocolVersions":[2],"forwardedGuard":true}"""
    dialer.serve =
      { answer(it, "HTTP/1.1 200 OK\r\ncontent-length: ${body.length}\r\n\r\n$body") }
    val done = CountDownLatch(1)
    transport.exchange(
      machine,
      MeshExchangeRequest("POST", MeshExchangeRequest.SESSION_PATH, "{}")
    ) {
      done.countDown()
    }
    assertTrue(done.await(10, TimeUnit.SECONDS))
    assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(machine, true).mode)
    dialer.serve = null
    return transport
  }

  private fun isOpen(fd: Int) = File("/proc/self/fd/$fd").exists()

  private fun openDescriptors() = File("/proc/self/fd").list()?.size ?: 0

  @Test
  fun anFdStreamReadsWritesWakesAndClosesOnce() {
    val (mine, theirs) = ParcelFileDescriptor.createSocketPair()
    val fd = mine.detachFd()
    val stream = FdMeshStream(fd)
    val peer = Peer(false, theirs)
    stream.write("ping".toByteArray(), 0, 4)
    assertArrayEquals("ping".toByteArray(), peer.read(4))
    peer.write("pong".toByteArray())
    val buffer = ByteArray(16)
    assertEquals(4, stream.read(buffer, 0, buffer.size))
    // A read blocked on the descriptor ends when another thread shuts it down.
    val ended = CountDownLatch(1)
    var result = 0
    Thread {
      result = stream.read(buffer, 0, buffer.size)
      ended.countDown()
    }.start()
    Thread.sleep(200)
    assertEquals(1L, ended.count)
    stream.shutdown()
    assertTrue("shutdown wakes a blocked read", ended.await(5, TimeUnit.SECONDS))
    assertEquals(-1, result)
    assertTrue("the number stays allocated until close", isOpen(fd))
    stream.close()
    assertFalse(isOpen(fd))
    stream.close() // a second close does nothing, and never closes a reused number
    peer.close()
  }

  @Test
  fun bytesCrossBothWaysOverRealDescriptors() {
    val dialer = FdDialer()
    val transport = forwarding(dialer)
    val up = Random.nextBytes(2 * 1024 * 1024)
    val down = Random.nextBytes(2 * 1024 * 1024)
    var received = ByteArray(0)
    val saw = CountDownLatch(1)
    dialer.serve = { peer ->
      val writer = Thread { peer.write(down) }.apply { start() }
      received = peer.read(up.size)
      writer.join()
      saw.countDown()
      peer.read(1)
      peer.close()
    }
    Socket("127.0.0.1", transport.listeners().first().port).use { client ->
      client.soTimeout = 20_000
      Thread { client.getOutputStream().write(up) }.start()
      val back = ByteArray(down.size)
      var offset = 0
      while (offset < back.size) {
        val read = client.getInputStream().read(back, offset, back.size - offset)
        if (read < 0) break
        offset += read
      }
      assertTrue(saw.await(20, TimeUnit.SECONDS))
      assertArrayEquals(down, back)
      assertArrayEquals(up, received)
    }
  }

  @Test
  fun aHalfCloseKeepsTheStreamAndEveryDescriptorIsReleased() {
    val dialer = FdDialer()
    val transport = forwarding(dialer)
    val sawEof = AtomicBoolean(false)
    dialer.serve = { peer ->
      peer.read(7)
      // No EOF arrives from the client's half-close: the stream is not shut down.
      if (peer.endsWithin(300)) sawEof.set(true)
      peer.write("response".toByteArray())
      peer.close()
    }
    val before = openDescriptors()
    repeat(20) {
      Socket("127.0.0.1", transport.listeners().first().port).use { client ->
        client.soTimeout = 5_000
        client.getOutputStream().write("request".toByteArray())
        client.shutdownOutput()
        assertEquals("response", String(client.getInputStream().readBytes()))
      }
    }
    val deadline = System.nanoTime() + 5_000_000_000L
    while (transport.openConnections(machine) > 0 &&
      System.nanoTime() < deadline
    ) {
      Thread.sleep(20)
    }
    assertEquals(0, transport.openConnections(machine))
    assertFalse("the forwarder shut the stream down on the client's half-close", sawEof.get())
    val forwarded = dialer.handed.drop(1)
    assertEquals(20, forwarded.size)
    while (forwarded.any { isOpen(it) } && System.nanoTime() < deadline) Thread.sleep(20)
    assertTrue(
      "a dialled descriptor was never closed",
      forwarded.none { isOpen(it) } || openDescriptors() <= before
    )
  }

  @Test
  fun theBackgroundClosesConnectionsAndTheirDescriptors() {
    val dialer = FdDialer()
    val transport = forwarding(dialer)
    val ready = CountDownLatch(1)
    val ended = CountDownLatch(1)
    dialer.serve = { peer ->
      peer.read(1)
      ready.countDown()
      // Reads end once the forwarder closes its side.
      peer.read(Int.MAX_VALUE)
      peer.close()
      ended.countDown()
    }
    Socket("127.0.0.1", transport.listeners().first().port).use { client ->
      client.soTimeout = 5_000
      client.getOutputStream().write(1)
      assertTrue(ready.await(5, TimeUnit.SECONDS))
      val fd = dialer.handed.last()
      assertTrue(isOpen(fd))
      transport.enterBackground()
      assertTrue("the machine's stream ends", ended.await(5, TimeUnit.SECONDS))
      assertEquals(-1, client.getInputStream().read())
      val deadline = System.nanoTime() + 5_000_000_000L
      while (isOpen(fd) && System.nanoTime() - deadline < 0) Thread.sleep(20)
      assertFalse("the dialled descriptor was never closed", isOpen(fd))
    }
    assertEquals(MeshListenerMode.REFUSING, transport.listeners().first().mode)
    assertEquals(0, transport.openConnections(machine))
  }
}
