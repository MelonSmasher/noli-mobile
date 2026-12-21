package codes.noli.mobile.mesh.transport

import java.io.IOException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.util.Locale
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
              System.nanoTime() - deadline >= 0 -> MeshFailure.timedOut()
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
 * everything it buffers. Progress is kept across feeds (where the head
 * search stopped, which chunks were decoded), and the buffer grows
 * geometrically, so however finely an answer arrives each byte is handled a
 * bounded number of times.
 */
internal class HttpResponseParser(
  private val limit: Int
) {
  private var data = ByteArray(minOf(limit, INITIAL_CAPACITY))
  private var size = 0

  /** Where the current head starts (past any 1xx answers), and where to resume looking for its end. */
  private var headStart = 0
  private var headScan = 0
  private var head: Head? = null

  /** Chunked bodies: where the next chunk-size line starts, and what was decoded. */
  private var chunkCursor = 0

  /** Where to resume looking for the end of the line at [chunkCursor]. */
  private var lineScan = 0

  /** A chunk whose size line was read, waiting for its data: where its data starts, and its size; or -1. */
  private var pendingStart = -1
  private var pendingSize = 0
  private val chunked = java.io.ByteArrayOutputStream()
  private var lastChunkSeen = false

  private class Head(
    val status: Int,
    val bodyStart: Int,
    val contentLength: Long?,
    val chunked: Boolean
  )

  fun feed(
    bytes: ByteArray,
    count: Int
  ): MeshExchangeResponse? {
    if (size + count > limit) throw MeshFailure.tooLarge()
    if (size + count >
      data.size
    ) {
      data = data.copyOf(minOf(limit, maxOf(size + count, data.size * 2)))
    }
    System.arraycopy(bytes, 0, data, size, count)
    size += count
    return parse(atEOF = false)
  }

  fun finish(): MeshExchangeResponse =
    parse(atEOF = true)
      ?: throw MeshFailure.protocol("The paired machine closed the Mesh stream before answering.")

  private fun cutShort(): Nothing = throw MeshFailure.protocol(
    "The paired machine's answer was cut short."
  )

  private fun parse(atEOF: Boolean): MeshExchangeResponse? {
    while (head == null) {
      val found = nextHead(atEOF) ?: return null
      // 1xx answers (other than a protocol switch, which no allowed path asks for) precede the real one.
      if (found.status < 200) {
        if (found.status ==
          101
        ) {
          throw MeshFailure.protocol("The paired machine switched protocols.")
        }
        headStart = found.bodyStart
        headScan = found.bodyStart
        continue
      }
      head = found
      chunkCursor = found.bodyStart
      lineScan = found.bodyStart
    }
    val current = head ?: return null
    val text = body(current, atEOF) ?: if (atEOF) cutShort() else return null
    return MeshExchangeResponse(current.status, text)
  }

  /** The body as text once complete, by its framing; null while more must arrive. */
  private fun body(
    head: Head,
    atEOF: Boolean
  ): String? {
    if (head.status == 204 || head.status == 304) return ""
    if (head.chunked) {
      return if (dechunk()) {
        chunked.toByteArray().let {
          text(it, 0, it.size)
        }
      } else {
        null
      }
    }
    val length = head.contentLength
    if (length != null) {
      // Too large as soon as the head says so: the body could never fit after it.
      if (length > limit - head.bodyStart) throw MeshFailure.tooLarge()
      if (size - head.bodyStart < length) return null
      return text(data, head.bodyStart, length.toInt())
    }
    // Delimited by the end of the stream (the request asked for Connection: close).
    return if (atEOF) text(data, head.bodyStart, size - head.bodyStart) else null
  }

  /** A body as UTF-8; anything else is not an answer this app reads. */
  private fun text(
    bytes: ByteArray,
    offset: Int,
    length: Int
  ): String {
    // iOS's decoder would drop a byte order mark that this one keeps: neither platform reads one.
    if (length >= 3 && bytes[offset] == BOM_0 && bytes[offset + 1] == BOM_1 &&
      bytes[offset + 2] == BOM_2
    ) {
      throw MeshFailure.protocol("The paired machine's answer starts with a byte order mark.")
    }
    return try {
      Charsets.UTF_8
        .newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes, offset, length))
        .toString()
    } catch (error: CharacterCodingException) {
      throw MeshFailure.protocol("The paired machine's answer is not UTF-8.")
    }
  }

  private fun find(
    needle: ByteArray,
    from: Int
  ): Int {
    var index = maxOf(0, from)
    while (index <= size - needle.size) {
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

  /** The next head once its blank line arrived; the search resumes where it stopped. */
  @Suppress("ThrowsCount", "CyclomaticComplexMethod")
  private fun nextHead(atEOF: Boolean): Head? {
    val end = find(HEAD_END, headScan)
    if (end < 0) {
      // The needle may straddle two feeds.
      headScan = maxOf(headStart, size - HEAD_END.size + 1)
      if (atEOF) cutShort()
      return null
    }
    val lines = String(data, headStart, end - headStart, Charsets.ISO_8859_1).split("\r\n")
    if (hasBareLineBreak(
        lines.first()
      )
    ) {
      throw MeshFailure.protocol("The answer has no status line.")
    }
    val parts = lines.first().split(" ", limit = 3)
    val status = parts.getOrNull(1)?.takeIf { it.length == 3 }?.toIntOrNull()
    if (parts.size < 2 || (parts[0] != "HTTP/1.1" && parts[0] != "HTTP/1.0") || status == null ||
      status !in 100..599
    ) {
      throw MeshFailure.protocol("The answer is not HTTP/1.1.")
    }
    var contentLength: Long? = null
    var chunked = false
    for (line in lines.drop(1)) {
      // A field name is a token right up to its colon: no folded lines, no bare CR or LF and no
      // space before the colon, any of which another reader could frame another way.
      if (!isFieldLine(line)) throw MeshFailure.protocol("The answer has a malformed header.")
      val colon = line.indexOf(':')
      // Locale.ROOT, as Kotlin's lowercase() already is, said outright: in a Turkish locale a
      // default-locale `I` would lowercase to a dotless `ı`.
      val name = line.substring(0, colon).lowercase(Locale.ROOT)
      val value = line.substring(colon + 1).trim(::isSpaceOrTab)
      when (name) {
        "content-length" -> {
          val length = value.takeIf {
            it.isNotEmpty() && it.all { c -> c in '0'..'9' }
          }?.toLongOrNull()
          if (length == null || (contentLength != null && contentLength != length)) {
            throw MeshFailure.protocol("The answer has an invalid Content-Length.")
          }
          contentLength = length
        }

        "transfer-encoding" -> {
          // Exactly one `chunked`: anything else frames the body ambiguously.
          if (value.lowercase(Locale.ROOT) != "chunked" || chunked) {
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

  /**
   * Decodes whole chunks from [chunkCursor] on; true once the last chunk and
   * its trailers arrived. Sizes are bounded before any offset arithmetic, so
   * a peer's size can never overflow it. A line's end is looked for from
   * where the last search stopped, and a size line is read once, so each
   * byte is looked at a bounded number of times.
   */
  private fun dechunk(): Boolean {
    while (!lastChunkSeen) {
      if (pendingStart < 0) {
        val lineEnd = nextLineEnd()
        if (lineEnd < 0) return false
        val chunkSize = chunkSize(lineEnd)
        // The chunk and its CRLF must fit in what the limit leaves after its size line: one that
        // cannot is refused now, not once the limit is reached or the exchange times out.
        if (chunkSize != 0L &&
          chunkSize > limit.toLong() - (lineEnd + 2) - 2
        ) {
          throw MeshFailure.tooLarge()
        }
        chunkCursor = lineEnd + 2
        lineScan = chunkCursor
        if (chunkSize == 0L) {
          lastChunkSeen = true
          break
        }
        pendingStart = chunkCursor
        pendingSize = chunkSize.toInt()
      }
      val start = pendingStart
      val length = pendingSize
      if (size - start < length + 2) return false
      if (data[start + length] != CR || data[start + length + 1] != LF) {
        throw MeshFailure.protocol("The answer has a malformed chunk.")
      }
      chunked.write(data, start, length)
      pendingStart = -1
      chunkCursor = start + length + 2
      lineScan = chunkCursor
    }
    // Trailers, read by the same rules as headers, then an empty line.
    while (true) {
      val lineEnd = nextLineEnd()
      if (lineEnd < 0) return false
      if (lineEnd == chunkCursor) return true
      if (!isFieldLine(String(data, chunkCursor, lineEnd - chunkCursor, Charsets.ISO_8859_1))) {
        throw MeshFailure.protocol("The answer has a malformed trailer.")
      }
      chunkCursor = lineEnd + 2
      lineScan = chunkCursor
    }
  }

  /** The end of the line at [chunkCursor], resuming the search where it stopped; -1 while it has not arrived. */
  private fun nextLineEnd(): Int {
    val end = find(CRLF, maxOf(chunkCursor, lineScan))
    if (end < 0) lineScan = maxOf(chunkCursor, size - CRLF.size + 1)
    return end
  }

  /** A chunk-size line: hex digits, then optional extensions after a `;`. */
  private fun chunkSize(lineEnd: Int): Long {
    // Extensions are visible ASCII, spaces and tabs only: no bare CR or LF, no control bytes.
    for (index in chunkCursor until lineEnd) {
      val byte = data[index].toInt() and BYTE_MASK
      if (byte !in VISIBLE_ASCII &&
        byte != TAB
      ) {
        throw MeshFailure.protocol("The answer has a malformed chunk.")
      }
    }
    val sizeText = String(
      data,
      chunkCursor,
      lineEnd - chunkCursor,
      Charsets.ISO_8859_1
    ).substringBefore(';').trim(::isSpaceOrTab)
    return sizeText
      .takeIf { it.isNotEmpty() && it.length <= 8 && it.all { c -> c in HEX } }
      ?.toLong(16)
      ?: throw MeshFailure.protocol("The answer has a malformed chunk.")
  }

  /** HTTP's optional whitespace only (space and tab), as iOS trims it: nothing else counts. */
  private fun isSpaceOrTab(char: Char): Boolean = char == ' ' || char == '\t'

  /** A field (header or trailer) line: a token name right up to its colon, and no bare CR or LF. */
  private fun isFieldLine(line: String): Boolean {
    val colon = line.indexOf(':')
    return !hasBareLineBreak(line) && colon > 0 && line.substring(0, colon).all(::isTokenChar)
  }

  private fun hasBareLineBreak(line: String): Boolean = line.any { it == '\r' || it == '\n' }

  /** RFC 9110 `tchar`. */
  private fun isTokenChar(char: Char): Boolean =
    char in '0'..'9' || char in 'a'..'z' || char in 'A'..'Z' || char in TOKEN_SYMBOLS

  private companion object {
    const val TOKEN_SYMBOLS = "!#$%&'*+-.^_`|~"
    const val BOM_0: Byte = 0xEF.toByte()
    const val BOM_1: Byte = 0xBB.toByte()
    const val BOM_2: Byte = 0xBF.toByte()
    const val BYTE_MASK = 0xFF
    const val TAB = 0x09
    val VISIBLE_ASCII = 0x20..0x7E
    const val CR: Byte = 13
    const val LF: Byte = 10
    const val INITIAL_CAPACITY = 64 * 1024
    val CRLF = byteArrayOf(CR, LF)
    val HEX = ('0'..'9').toSet() + ('a'..'f') + ('A'..'F')
    val HEAD_END = byteArrayOf(CR, LF, CR, LF)
  }
}
