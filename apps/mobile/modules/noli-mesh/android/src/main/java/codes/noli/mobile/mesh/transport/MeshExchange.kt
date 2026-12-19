package codes.noli.mobile.mesh.transport

import java.io.IOException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * One request the app makes and reads itself over an unforwarded dial.
 *
 * An unforwarded stream carries this phone's Mesh identity: the paired
 * server may answer on it from that identity alone (noli_mesh.h). So only
 * the requests the route follower needs before a listener may forward are
 * allowed, and the check lives here, in native code:
 *
 * - `POST /api/mesh/session`: the session grant;
 * - `GET` and `POST /api/mesh/update`: the server's update status and request;
 * - `GET /.well-known/noli/environment`: the server's descriptor.
 */
class MeshExchangeRequest(
  val method: String,
  val path: String,
  val body: String?
) {
  init {
    if ("$method $path" !in ALLOWED) throw MeshFailure.notAllowed()
    if (body != null) {
      if (method !=
        "POST"
      ) {
        throw MeshFailure("invalid_argument", "Only a POST exchange carries a body.")
      }
      if (body.toByteArray(Charsets.UTF_8).size > MAX_BODY_BYTES) {
        throw MeshFailure("invalid_argument", "The exchange body is too large.")
      }
    }
  }

  val isSession: Boolean get() = method == "POST" && path == SESSION_PATH

  /**
   * HTTP/1.1 with `Connection: close`. The stream is never half-closed
   * after it: a Mesh stream carries no half-close, so a shutdown would end
   * the whole stream.
   */
  fun encoded(): ByteArray {
    val payload = (body ?: "").toByteArray(Charsets.UTF_8)
    val head =
      buildString {
        append("$method $path HTTP/1.1\r\n")
        append("Host: mesh.invalid\r\n")
        append("Accept: application/json\r\n")
        append("Content-Length: ${payload.size}\r\n")
        if (body != null) append("Content-Type: application/json\r\n")
        append("Connection: close\r\n\r\n")
      }
    return head.toByteArray(Charsets.US_ASCII) + payload
  }

  companion object {
    const val SESSION_PATH = "/api/mesh/session"
    const val UPDATE_PATH = "/api/mesh/update"
    const val DESCRIPTOR_PATH = "/.well-known/noli/environment"
    const val MAX_BODY_BYTES = 16 * 1024

    /** Method and path pairs an exchange may use, exactly. */
    val ALLOWED: Set<String> =
      setOf(
        "POST $SESSION_PATH",
        "GET $UPDATE_PATH",
        "POST $UPDATE_PATH",
        "GET $DESCRIPTOR_PATH",
      )
  }
}

data class MeshExchangeResponse(
  val status: Int,
  val body: String
)

data class MeshExchangeLimits(
  /** The whole answer: status line, headers and body. */
  val responseBytes: Int = 256 * 1024,
  /** From the first byte written until the answer is complete. */
  val timeoutMs: Long = 15_000
)

/** HTTP/1.1 over a dialled stream: write the request, read one answer. */
object MeshExchange {
  private const val CHUNK = 32 * 1024
  private const val WATCH_SLICE_MS = 50L

  /**
   * Sends [request] and reads the answer within [limits]. A watchdog shuts
   * the stream down at the deadline or once [isCancelled] (the app went to
   * the background), which ends a blocked read or write. The caller still
   * owns and closes [stream].
   */
  fun perform(
    stream: MeshStream,
    request: MeshExchangeRequest,
    limits: MeshExchangeLimits = MeshExchangeLimits(),
    isCancelled: () -> Boolean = { false }
  ): MeshExchangeResponse {
    val ended = AtomicReference<MeshFailure?>(null)
    val deadline = System.nanoTime() + limits.timeoutMs * 1_000_000
    val done = CountDownLatch(1)
    val watchdog =
      Thread({
        while (!done.await(WATCH_SLICE_MS, TimeUnit.MILLISECONDS)) {
          val why =
            when {
              isCancelled() -> MeshFailure.cancelled()
              System.nanoTime() >= deadline -> MeshFailure.timedOut()
              else -> null
            }
          if (why != null) {
            ended.compareAndSet(null, why)
            stream.shutdown()
            break
          }
        }
      }, "noli-mesh-exchange-watchdog").apply {
        isDaemon = true
        start()
      }
    try {
      // Nothing is written once the caller gave up: the stream carries this phone's identity.
      if (isCancelled()) throw MeshFailure.cancelled()
      val bytes = request.encoded()
      try {
        stream.write(bytes, 0, bytes.size)
      } catch (error: IOException) {
        throw ended.get()
          ?: MeshFailure.protocol("The paired machine closed the Mesh stream.")
      }
      val parser = HttpResponseParser(limits.responseBytes)
      val buffer = ByteArray(CHUNK)
      while (true) {
        val count =
          try {
            stream.read(buffer, 0, buffer.size)
          } catch (error: IOException) {
            throw ended.get()
              ?: MeshFailure.protocol("The paired machine closed the Mesh stream.")
          }
        ended.get()?.let { throw it }
        if (count < 0) return parser.finish()
        parser.feed(buffer, count)?.let { return it }
      }
    } finally {
      done.countDown()
      watchdog.join()
    }
  }
}

/**
 * An incremental HTTP/1.1 response reader: Content-Length, chunked, or
 * close-delimited bodies, informational answers skipped, and a hard cap on
 * everything it buffers.
 */
internal class HttpResponseParser(
  private val limit: Int
) {
  private var data = ByteArray(0)

  private class Head(
    val status: Int,
    val bodyStart: Int,
    val contentLength: Int?,
    val chunked: Boolean
  )

  fun feed(
    bytes: ByteArray,
    count: Int
  ): MeshExchangeResponse? {
    if (data.size + count > limit) throw MeshFailure.tooLarge()
    data += bytes.copyOf(count)
    return parse(atEOF = false)
  }

  fun finish(): MeshExchangeResponse =
    parse(atEOF = true)
      ?: throw MeshFailure.protocol(
        "The paired machine closed the Mesh stream before answering."
      )

  private fun cutShort(): Nothing = throw MeshFailure.protocol(
    "The paired machine's answer was cut short."
  )

  @Suppress("ReturnCount", "LoopWithTooManyJumpStatements")
  private fun parse(atEOF: Boolean): MeshExchangeResponse? {
    var start = 0
    while (true) {
      val head = head(start, atEOF) ?: return null
      if (head.status in 100..199) {
        // 1xx answers (other than a protocol switch, which no allowed path asks for) precede the real one.
        if (head.status ==
          101
        ) {
          throw MeshFailure.protocol("The paired machine switched protocols.")
        }
        start = head.bodyStart
        continue
      }
      if (head.status == 204 ||
        head.status == 304
      ) {
        return MeshExchangeResponse(head.status, "")
      }
      if (head.chunked) {
        val body = dechunk(head.bodyStart) ?: if (atEOF) cutShort() else return null
        return MeshExchangeResponse(head.status, text(body, 0, body.size))
      }
      val length = head.contentLength
      if (length != null) {
        if (length > limit) throw MeshFailure.tooLarge()
        if (data.size - head.bodyStart < length) {
          if (atEOF) cutShort()
          return null
        }
        return MeshExchangeResponse(head.status, text(data, head.bodyStart, length))
      }
      // Delimited by the end of the stream (the request asked for Connection: close).
      if (!atEOF) return null
      return MeshExchangeResponse(
        head.status,
        text(
          data,
          head.bodyStart,
          data.size - head.bodyStart
        )
      )
    }
  }

  /** A body as UTF-8; anything else is not an answer this app reads. */
  private fun text(
    bytes: ByteArray,
    offset: Int,
    length: Int
  ): String =
    try {
      Charsets.UTF_8
        .newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes, offset, length))
        .toString()
    } catch (error: CharacterCodingException) {
      throw MeshFailure.protocol("The paired machine's answer is not UTF-8.")
    }

  private fun find(
    needle: ByteArray,
    from: Int
  ): Int {
    var index = from
    while (index <= data.size - needle.size) {
      var match = true
      for (offset in needle.indices) {
        if (data[index + offset] != needle[offset]) {
          match = false
          break
        }
      }
      if (match) return index
      index += 1
    }
    return -1
  }

  @Suppress("ThrowsCount", "CyclomaticComplexMethod")
  private fun head(
    start: Int,
    atEOF: Boolean
  ): Head? {
    val end = find(HEAD_END, start)
    if (end < 0) {
      if (atEOF) cutShort()
      return null
    }
    val lines = String(data, start, end - start, Charsets.ISO_8859_1).split("\r\n")
    val parts = lines.first().split(" ", limit = 3)
    val status = parts.getOrNull(1)?.takeIf { it.length == 3 }?.toIntOrNull()
    if (parts.size < 2 || !parts[0].startsWith("HTTP/1.") || status == null ||
      status !in 100..599
    ) {
      throw MeshFailure.protocol("The answer is not HTTP/1.1.")
    }
    var contentLength: Int? = null
    var chunked = false
    for (line in lines.drop(1)) {
      val colon = line.indexOf(':')
      if (colon < 0) throw MeshFailure.protocol("The answer has a malformed header.")
      val name = line.substring(0, colon).trim().lowercase()
      val value = line.substring(colon + 1).trim()
      when (name) {
        "content-length" -> {
          val length = value.takeIf {
            it.isNotEmpty() && it.all { c -> c in '0'..'9' }
          }?.toIntOrNull()
          if (length == null || (contentLength != null && contentLength != length)) {
            throw MeshFailure.protocol("The answer has an invalid Content-Length.")
          }
          contentLength = length
        }

        "transfer-encoding" -> {
          // Exactly one `chunked`: anything else frames the body ambiguously.
          if (value.lowercase() != "chunked" || chunked) {
            throw MeshFailure.protocol(
              "The answer uses a transfer coding this app does not read."
            )
          }
          chunked = true
        }
      }
    }
    if (chunked && contentLength != null) {
      throw MeshFailure.protocol("The answer frames its body two ways.")
    }
    return Head(status, end + HEAD_END.size, contentLength, chunked)
  }

  /** The decoded body once the last chunk and its trailers arrived, else null. */
  private fun dechunk(start: Int): ByteArray? {
    val body = java.io.ByteArrayOutputStream()
    var index = start
    while (true) {
      val lineEnd = find(CRLF, index)
      if (lineEnd < 0) return null
      val sizeText = String(
        data,
        index,
        lineEnd - index,
        Charsets.ISO_8859_1
      ).substringBefore(';').trim()
      // Bounded before any offset arithmetic, so a peer's size can never overflow it.
      val size =
        sizeText
          .takeIf { it.isNotEmpty() && it.length <= 8 && it.all { c -> c in HEX } }
          ?.toLong(16)
          ?: throw MeshFailure.protocol("The answer has a malformed chunk.")
      if (size > limit) throw MeshFailure.tooLarge()
      index = lineEnd + 2
      if (size == 0L) {
        // Trailers, then an empty line.
        while (true) {
          val trailerEnd = find(CRLF, index)
          if (trailerEnd < 0) return null
          if (trailerEnd == index) return body.toByteArray()
          index = trailerEnd + 2
        }
      }
      val length = size.toInt()
      if (data.size - index < length + 2) return null
      body.write(data, index, length)
      if (data[index + length] != CR || data[index + length + 1] != LF) {
        throw MeshFailure.protocol("The answer has a malformed chunk.")
      }
      index += length + 2
    }
  }

  private companion object {
    const val CR: Byte = 13
    const val LF: Byte = 10
    val CRLF = byteArrayOf(CR, LF)
    val HEX = ('0'..'9').toSet() + ('a'..'f') + ('A'..'F')
    val HEAD_END = byteArrayOf(CR, LF, CR, LF)
  }
}
