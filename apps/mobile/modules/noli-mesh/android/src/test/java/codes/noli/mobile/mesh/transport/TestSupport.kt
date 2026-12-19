package codes.noli.mobile.mesh.transport

import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.channels.ServerSocketChannel
import java.nio.channels.SocketChannel
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.random.Random

val MACHINE_A = "a".repeat(64)
val MACHINE_B = "b".repeat(64)

/**
 * A kernel stream socket pair standing in for one of Mesh Core's dials:
 * blocking, with the kernel's buffers as the only buffering, so partial
 * writes, backpressure and EOF behave as on a real descriptor. Loopback TCP,
 * because Android's unit-test API has no AF_UNIX channels; the instrumented
 * tests (src/androidTest) use real AF_UNIX socketpairs.
 */
fun streamPair(): Pair<SocketChannel, SocketChannel> {
  ServerSocketChannel.open().use { server ->
    server.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0))
    val client = SocketChannel.open(server.localAddress)
    val accepted = server.accept()
    return client to accepted
  }
}

/**
 * The transport's end of a fake dial: counts how often it was released. Once [brokenPipe] is
 * counted down, a write fails as a write to a machine that stopped reading does (EPIPE), and
 * [pipeBroke] counts down; reads go on.
 */
class ChannelStream(
  private val channel: SocketChannel,
  private val brokenPipe: CountDownLatch? = null
) : MeshStream {
  val closes = AtomicInteger(0)
  val pipeBroke = CountDownLatch(1)

  override fun read(
    buffer: ByteArray,
    offset: Int,
    length: Int
  ): Int = channel.read(ByteBuffer.wrap(buffer, offset, length))

  override fun write(
    buffer: ByteArray,
    offset: Int,
    length: Int
  ) {
    if (brokenPipe != null && brokenPipe.count == 0L) {
      pipeBroke.countDown()
      throw IOException("Broken pipe")
    }
    val wrapped = ByteBuffer.wrap(buffer, offset, length)
    while (wrapped.hasRemaining()) channel.write(wrapped)
  }

  override fun shutdown() {
    try {
      channel.shutdownInput()
      channel.shutdownOutput()
    } catch (ignored: IOException) {
      // Already closed.
    }
  }

  override fun close() {
    closes.incrementAndGet()
    channel.close()
  }
}

/** The machine's end of a fake dial, driven by the test. */
class Peer(
  val instanceId: String,
  val forwarded: Boolean,
  val channel: SocketChannel,
  val stream: ChannelStream
) {
  fun write(bytes: ByteArray) {
    val buffer = ByteBuffer.wrap(bytes)
    while (buffer.hasRemaining()) channel.write(buffer)
  }

  /** Reads until [count] bytes arrived or the stream ended. */
  fun read(count: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buffer = ByteBuffer.allocate(64 * 1024)
    while (out.size() < count) {
      buffer.clear()
      buffer.limit(minOf(buffer.capacity(), count - out.size()))
      val read = channel.read(buffer)
      if (read < 0) break
      out.write(buffer.array(), 0, read)
    }
    return out.toByteArray()
  }

  /** Reads to the end; null if nothing ended it within [timeoutMs]. */
  fun readToEnd(timeoutMs: Long = 5_000): ByteArray? {
    val result = arrayOfNulls<ByteArray>(1)
    val done = CountDownLatch(1)
    Thread {
      result[0] = read(Int.MAX_VALUE)
      done.countDown()
    }.apply {
      isDaemon = true
      start()
    }
    return if (done.await(timeoutMs, TimeUnit.MILLISECONDS)) result[0] else null
  }

  fun close() = channel.close()
}

/** Mesh Core's dials, faked with socket pairs. The transport gets one end (owned); the test plays the machine. */
class FakeDialer : MeshDialer {
  private val lock = Any()
  private val recorded = ArrayList<Peer>()
  private val gates = HashMap<String, Semaphore>()
  private val forwardedGates = HashMap<String, Semaphore>()
  private val forwardedFailures = HashMap<String, MeshFailure>()
  private val failures = HashMap<String, MeshFailure>()
  private val nextGates = HashMap<String, Semaphore>()
  private val heldNext = HashMap<String, Semaphore>()

  @Volatile var serve: ((Peer) -> Unit)? = null

  @Volatile override var forwardedDialAvailable = true

  @Volatile var waitReadyFailure: MeshFailure? = null

  /** Hands forwarded streams that fail every write once it is counted down (EPIPE). */
  @Volatile var brokenPipe: CountDownLatch? = null

  val dials: List<Peer> get() = synchronized(lock) { recorded.toList() }

  /** Dials waiting at a [hold] gate right now: the dial has begun. */
  val waiting = AtomicInteger(0)

  /** Forwarded dials waiting at a [holdForwarded] gate right now. */
  val forwardedWaiting = AtomicInteger(0)

  fun hold(instanceId: String) = synchronized(lock) { gates[instanceId] = Semaphore(0) }

  fun release(
    instanceId: String,
    count: Int = 1
  ) = synchronized(lock) { gates[instanceId] }?.release(count)

  fun fail(
    instanceId: String,
    failure: MeshFailure?
  ) = synchronized(lock) {
    if (failure ==
      null
    ) {
      failures.remove(instanceId)
    } else {
      failures[instanceId] = failure
    }
  }

  /** Makes only [instanceId]'s next unforwarded dial wait, until [releaseHeld]; the dials after it go through. */
  fun holdNext(instanceId: String) = synchronized(lock) { nextGates[instanceId] = Semaphore(0) }

  fun releaseHeld(instanceId: String) = synchronized(lock) {
    heldNext.remove(instanceId)
  }?.release()

  /** Like [hold], [release] and [fail], for forwarded dials only. */
  fun holdForwarded(instanceId: String) = synchronized(lock) {
    forwardedGates[instanceId] =
      Semaphore(0)
  }

  fun releaseForwarded(instanceId: String) = synchronized(lock) {
    forwardedGates[instanceId]
  }?.release()

  fun failForwarded(
    instanceId: String,
    failure: MeshFailure
  ) = synchronized(lock) { forwardedFailures[instanceId] = failure }

  override fun dial(
    instanceId: String,
    forwarded: Boolean
  ): MeshStream {
    if (forwarded) {
      synchronized(lock) { forwardedGates[instanceId] }?.let { gate ->
        forwardedWaiting.incrementAndGet()
        gate.acquire()
        forwardedWaiting.decrementAndGet()
      }
      synchronized(lock) { forwardedFailures[instanceId] }?.let { throw it }
    } else {
      synchronized(lock) {
        nextGates.remove(instanceId)?.also {
          heldNext[instanceId] = it
          waiting.incrementAndGet()
        }
      }?.let { gate ->
        gate.acquire()
        waiting.decrementAndGet()
      }
    }
    synchronized(lock) { gates[instanceId] }?.let { gate ->
      waiting.incrementAndGet()
      gate.acquire()
      waiting.decrementAndGet()
    }
    synchronized(lock) { failures[instanceId] }?.let { throw it }
    val (mine, theirs) = streamPair()
    val stream = ChannelStream(mine, if (forwarded) brokenPipe else null)
    val peer = Peer(instanceId, forwarded, theirs, stream)
    synchronized(lock) { recorded += peer }
    serve?.let { handler ->
      Thread { handler(peer) }.apply {
        isDaemon = true
        start()
      }
    }
    return stream
  }

  override fun waitReady(
    instanceId: String,
    timeoutMs: Int
  ) {
    synchronized(lock) { gates[instanceId] }?.acquire()
    waitReadyFailure?.let { throw it }
  }
}

/** A blocking TCP client on 127.0.0.1 with a read timeout. */
fun connectLoopback(
  port: Int,
  timeoutMs: Int = 5_000
): Socket =
  Socket().apply {
    connect(InetSocketAddress("127.0.0.1", port), timeoutMs)
    soTimeout = timeoutMs
  }

/** Reads to the end; `null` if the read timed out first. */
fun Socket.readToEnd(): ByteArray? =
  try {
    getInputStream().readBytes()
  } catch (timeout: java.net.SocketTimeoutException) {
    null
  } catch (reset: IOException) {
    ByteArray(0)
  }

fun Socket.readExactly(count: Int): ByteArray {
  val out = ByteArray(count)
  var offset = 0
  val input = getInputStream()
  while (offset < count) {
    val read = input.read(out, offset, count - offset)
    if (read < 0) break
    offset += read
  }
  return out.copyOf(offset)
}

fun randomBytes(count: Int): ByteArray = Random.nextBytes(count)

/** Polls [condition] until it holds or [timeoutMs] passes. */
fun eventually(
  timeoutMs: Long = 5_000,
  condition: () -> Boolean
): Boolean {
  val end = System.nanoTime() + timeoutMs * 1_000_000
  while (System.nanoTime() < end) {
    if (condition()) return true
    Thread.sleep(10)
  }
  return condition()
}

/** A grant as Noli answers `POST /api/mesh/session`. */
fun grantResponse(
  guarded: Boolean,
  guardValue: String = "true"
): String {
  val body =
    if (guarded) {
      "{\"bearerToken\":\"t\",\"protocolVersions\":[2],\"serverVersion\":\"0.2.0\",\"forwardedGuard\":$guardValue}"
    } else {
      "{\"bearerToken\":\"t\",\"protocolVersions\":[2],\"serverVersion\":\"0.2.0\"}"
    }
  val length = body.toByteArray().size
  return "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n" +
    "content-length: $length\r\nconnection: close\r\n\r\n$body"
}

/** Reads one request on the machine's end: its head and a Content-Length body. */
fun readRequest(peer: Peer): String {
  val head = java.io.ByteArrayOutputStream()
  val one = ByteBuffer.allocate(1)
  while (!head.toByteArray().endsWithHeadEnd()) {
    one.clear()
    if (peer.channel.read(one) <= 0) break
    head.write(one.array()[0].toInt())
  }
  val text = String(head.toByteArray())
  val length =
    text
      .split("\r\n")
      .firstOrNull { it.lowercase().startsWith("content-length:") }
      ?.substringAfter(':')
      ?.trim()
      ?.toIntOrNull() ?: 0
  return text + String(peer.read(length))
}

/** Answers [response] on a machine's end whose request was read, and closes it. */
fun respond(
  peer: Peer,
  response: String
) {
  try {
    peer.write(response.toByteArray())
  } catch (ignored: IOException) {
    // The exchange gave up first.
  }
  peer.close()
}

/** Like [answer], but keeps the stream open until the exchange ends it. */
fun answerAndHold(
  peer: Peer,
  response: String
) {
  val head = java.io.ByteArrayOutputStream()
  val one = ByteBuffer.allocate(1)
  while (!head.toByteArray().endsWithHeadEnd()) {
    one.clear()
    if (peer.channel.read(one) <= 0) break
    head.write(one.array()[0].toInt())
  }
  try {
    peer.write(response.toByteArray())
  } catch (ignored: IOException) {
    // The exchange gave up first.
  }
  peer.readToEnd(timeoutMs = 20_000)
  peer.close()
}

/** Serves one HTTP request on the machine's end: reads the head, answers [response], closes. */
fun answer(
  peer: Peer,
  response: String
) {
  val head = java.io.ByteArrayOutputStream()
  val one = ByteBuffer.allocate(1)
  while (!head.toByteArray().endsWithHeadEnd()) {
    one.clear()
    if (peer.channel.read(one) <= 0) break
    head.write(one.array()[0].toInt())
  }
  try {
    peer.write(response.toByteArray())
  } catch (ignored: IOException) {
    // The exchange gave up first.
  }
  peer.close()
}

fun ByteArray.endsWithHeadEnd(): Boolean =
  size >= 4 && this[size - 4] == 13.toByte() && this[size - 3] == 10.toByte() &&
    this[size - 2] == 13.toByte() && this[size - 1] == 10.toByte()

/** Runs a transport exchange and waits for it. */
fun MeshTransport.exchangeNow(
  instanceId: String,
  method: String,
  path: String,
  body: String? = null,
  timeoutMs: Long = 10_000
): Result<MeshExchangeResponse> {
  val request =
    try {
      MeshExchangeRequest(method, path, body)
    } catch (failure: MeshFailure) {
      return Result.failure(failure)
    }
  val done = CountDownLatch(1)
  var outcome: Result<MeshExchangeResponse> = Result.failure(MeshFailure("test", "timed out"))
  exchange(instanceId, request) {
    outcome = it
    done.countDown()
  }
  done.await(timeoutMs, TimeUnit.MILLISECONDS)
  return outcome
}

val Result<*>.failureCode: String? get() = (exceptionOrNull() as? MeshFailure)?.code

/** A transport whose [machines] are bound and forwarding (after a guarded grant). */
fun forwardingTransport(
  dialer: FakeDialer,
  machines: List<String> = listOf(MACHINE_A),
  options: MeshTransport.Options = MeshTransport.Options(),
  events: (MeshMachineEvent) -> Unit = {}
): MeshTransport {
  val transport = MeshTransport(dialer, options, events)
  val previous = dialer.serve
  dialer.serve = { answer(it, grantResponse(guarded = true)) }
  for (machine in machines) {
    transport.bind(machine)
    val granted = transport.exchangeNow(machine, "POST", MeshExchangeRequest.SESSION_PATH, "{}")
    check(granted.getOrNull()?.status == 200) { "no grant: $granted" }
    transport.setForwarding(machine, true)
  }
  dialer.serve = previous
  return transport
}
