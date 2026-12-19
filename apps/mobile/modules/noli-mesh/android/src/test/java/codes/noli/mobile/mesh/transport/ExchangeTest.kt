package codes.noli.mobile.mesh.transport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** `exchange()`: the native path allowlist and HTTP/1.1 over a dialled stream. */
class ExchangeTest {
  @Test fun onlyTheAllowedRequestsAreBuilt() {
    for ((method, path) in listOf(
      "POST" to "/api/mesh/session",
      "GET" to "/api/mesh/update",
      "POST" to "/api/mesh/update",
      "GET" to "/.well-known/noli/environment",
    )) {
      MeshExchangeRequest(method, path, if (method == "POST") "{}" else null)
    }
    val refused =
      listOf(
        "GET" to "/api/mesh/session",
        "POST" to "/.well-known/noli/environment",
        "GET" to "/ws",
        "GET" to "/api/orchestration",
        "POST" to "/api/mesh/session/",
        "POST" to "/api/mesh/session?x=1",
        "POST" to "/api/mesh/../mesh/session",
        "post" to "/api/mesh/session",
        "PUT" to "/api/mesh/update",
        "DELETE" to "/api/mesh/update",
        "GET" to "http://127.0.0.1/.well-known/noli/environment",
        "GET" to "/.well-known/noli/environment\r\nX: 1",
        "GET" to "",
      )
    for ((method, path) in refused) {
      assertEquals(
        "$method $path",
        "not_allowed",
        runCatching {
          MeshExchangeRequest(method, path, null)
        }.failureCode
      )
    }
    assertEquals(
      "invalid_argument",
      runCatching {
        MeshExchangeRequest("GET", "/api/mesh/update", "{}")
      }.failureCode
    )
    assertEquals(
      "invalid_argument",
      runCatching {
        MeshExchangeRequest("POST", "/api/mesh/session", "x".repeat(16 * 1024 + 1))
      }.failureCode,
    )
  }

  @Test fun aRefusedPathIsNeverDialled() {
    val dialer = FakeDialer()
    val transport = MeshTransport(dialer) {}
    assertEquals(
      "not_allowed",
      transport.exchangeNow(MACHINE_A, "GET", "/api/orchestration").failureCode
    )
    assertTrue(dialer.dials.isEmpty())
  }

  @Test fun theRequestGoesOverAnUnforwardedDial() {
    val dialer = FakeDialer()
    var seen = ""
    dialer.serve = { peer ->
      val head = java.io.ByteArrayOutputStream()
      val one = java.nio.ByteBuffer.allocate(1)
      while (!head.toByteArray().endsWithHeadEnd()) {
        one.clear()
        if (peer.channel.read(one) <= 0) break
        head.write(one.array()[0].toInt())
      }
      seen = String(head.toByteArray() + peer.read(15))
      peer.write(grantResponse(true).toByteArray())
      peer.close()
    }
    val transport = MeshTransport(dialer) {}
    val body = "{\"clientKind\":1"
    val response = transport.exchangeNow(
      MACHINE_A,
      "POST",
      "/api/mesh/session",
      body
    ).getOrThrow()
    assertEquals(200, response.status)
    assertTrue(response.body.contains("\"forwardedGuard\":true"))
    assertEquals(
      "exchange() never uses the forwarded dial",
      listOf(false),
      dialer.dials.map {
        it.forwarded
      }
    )
    assertTrue(seen, seen.startsWith("POST /api/mesh/session HTTP/1.1\r\n"))
    assertTrue(seen.contains("\r\nContent-Length: 15\r\n"))
    assertTrue(seen.contains("\r\nContent-Type: application/json\r\n"))
    assertTrue(seen.contains("\r\nConnection: close\r\n"))
    assertTrue(seen.endsWith("\r\n\r\n$body"))
    assertEquals(1, dialer.dials.single().stream.closes.get())
  }

  @Test fun answersAreReadByLengthChunksOrClose() {
    val cases =
      listOf(
        Triple("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello", 200, "hello"),
        Triple(
          "HTTP/1.1 200 OK\r\ncontent-length: 5\r\nX-Other: y\r\n\r\nhelloEXTRA",
          200,
          "hello"
        ),
        Triple(
          "HTTP/1.1 409 Conflict\r\nTransfer-Encoding: chunked\r\n\r\n" +
            "4;ext=1\r\nwiki\r\n5\r\npedia\r\n0\r\nTrailer: x\r\n\r\n",
          409,
          "wikipedia",
        ),
        Triple(
          "HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\nno grant",
          403,
          "no grant"
        ),
        Triple(
          "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 202 Accepted\r\nContent-Length: 2\r\n\r\n{}",
          202,
          "{}"
        ),
        Triple("HTTP/1.1 204 No Content\r\n\r\n", 204, ""),
        Triple("HTTP/1.0 200 OK\r\n\r\nold", 200, "old"),
      )
    for ((raw, status, body) in cases) {
      val dialer = FakeDialer().apply { serve = { answer(it, raw) } }
      val response = MeshTransport(dialer) {
      }.exchangeNow(MACHINE_A, "GET", "/.well-known/noli/environment").getOrThrow()
      assertEquals(raw, status, response.status)
      assertEquals(raw, body, response.body)
    }
  }

  @Test fun headerNamesReadTheSameInATurkishLocale() {
    val previous = Locale.getDefault()
    Locale.setDefault(Locale.forLanguageTag("tr-TR"))
    try {
      val raw = "HTTP/1.1 200 OK\r\nTRANSFER-ENCODING: CHUNKED\r\n\r\n2\r\nhi\r\n0\r\n\r\n"
      val dialer = FakeDialer().apply { serve = { answer(it, raw) } }
      val response = MeshTransport(dialer) {
      }.exchangeNow(MACHINE_A, "GET", "/.well-known/noli/environment").getOrThrow()
      assertEquals(200, response.status)
      assertEquals("hi", response.body)
    } finally {
      Locale.setDefault(previous)
    }
  }

  @Test fun malformedOrCutShortAnswersFail() {
    for (raw in listOf(
      "",
      "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nshort",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel",
      "SSH-2.0-OpenSSH\r\n\r\n",
      "HTTP/1.1 2000 OK\r\n\r\n",
      "HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\n",
      "HTTP/1.1 101 Switching Protocols\r\n\r\n",
      // Framing that another reader could take another way.
      "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
      "HTTP/1.1 200 OK\r\nContent-Length: +2\r\n\r\n{}",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n+2\r\n{}\r\n0\r\n\r\n",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n123456789\r\nx\r\n0\r\n\r\n",
      // A chunk line with extensions and no size.
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n;17\r\n{}\r\n0\r\n\r\n",
      // Only HTTP/1.1 and HTTP/1.0 status lines.
      "HTTP/1.2 200 OK\r\nContent-Length: 2\r\n\r\n{}",
      "HTTP/1.10 200 OK\r\nContent-Length: 2\r\n\r\n{}",
      "HTTP/2 200 OK\r\nContent-Length: 2\r\n\r\n{}",
      // Header lines another reader could frame another way.
      "HTTP/1.1 200 OK\r\nX: v\nTransfer-Encoding: chunked\r\nContent-Length: 2\r\n\r\n{}",
      "HTTP/1.1 200 OK\r\nContent-Length : 2\r\n\r\n{}",
      "HTTP/1.1 200 OK\r\nX-A: b\r\n folded: x\r\nContent-Length: 2\r\n\r\n{}",
      "HTTP/1.1 200 OK\r\n: v\r\nContent-Length: 2\r\n\r\n{}",
      "HTTP/1.1 200 OK\rX\r\nContent-Length: 2\r\n\r\n{}",
      // Only space and tab are trimmed around a value, as on iOS.
      "HTTP/1.1 200 OK\r\nContent-Length: 2\u000C\r\n\r\n{}",
      // Chunk extensions and trailers follow the same rules.
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2;x\ny\r\n{}\r\n0\r\n\r\n",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2;x\u0001\r\n{}\r\n0\r\n\r\n",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\nnot a trailer\r\n\r\n",
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\nX : y\r\n\r\n",
    )) {
      val dialer = FakeDialer().apply { serve = { answer(it, raw) } }
      assertEquals(
        raw,
        "protocol",
        MeshTransport(dialer) {
        }.exchangeNow(MACHINE_A, "GET", "/api/mesh/update").failureCode
      )
    }
  }

  @Test fun theParserKeepsItsPlaceAcrossOneByteFeeds() {
    // Fed straight to the parser, byte by byte: every framing reads the same as whole.
    for ((raw, status, body) in listOf(
      Triple(
        "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" +
          "4\r\nwiki\r\n5;x=1\r\npedia\r\n0\r\nTrailer: y\r\nOther: z\r\n\r\n",
        200,
        "wikipedia"
      ),
      Triple("HTTP/1.1 201 Created\r\nContent-Length: 3\r\n\r\nabc", 201, "abc"),
      Triple("HTTP/1.1 204 No Content\r\n\r\n", 204, ""),
    )) {
      val parser = HttpResponseParser(1024)
      val bytes = raw.toByteArray()
      var response: MeshExchangeResponse? = null
      bytes.forEachIndexed { index, byte ->
        response = parser.feed(byteArrayOf(byte), 1)
        if (response !=
          null
        ) {
          assertEquals("complete only at its last byte: $raw", bytes.size - 1, index)
        }
      }
      assertEquals(raw, status, response?.status)
      assertEquals(raw, body, response?.body)
    }
    // A close-delimited body is complete at the end of the stream.
    val parser = HttpResponseParser(1024)
    for (byte in "HTTP/1.1 200 OK\r\n\r\nall".toByteArray()) {
      assertNull(
        parser.feed(byteArrayOf(byte), 1)
      )
    }
    assertEquals("all", parser.finish().body)
    // A malformed chunk line fails as soon as its line ends.
    val bad = HttpResponseParser(1024)
    for (byte in "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n;17\r".toByteArray()) {
      assertNull(bad.feed(byteArrayOf(byte), 1))
    }
    assertEquals("protocol", runCatching { bad.feed(byteArrayOf(10), 1) }.failureCode)
  }

  @Test fun aBodyWithAByteOrderMarkFails() {
    // iOS's decoder would drop it and this one would keep it: neither platform reads one.
    val dialer = FakeDialer()
    dialer.serve = { peer ->
      readRequest(peer)
      val body =
        byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) +
          "{\"forwardedGuard\":true}".toByteArray()
      peer.write("HTTP/1.1 200 OK\r\nContent-Length: ${body.size}\r\n\r\n".toByteArray() + body)
      peer.close()
    }
    assertEquals(
      "protocol",
      MeshTransport(dialer) {
      }.exchangeNow(MACHINE_A, "GET", "/.well-known/noli/environment").failureCode,
    )
  }

  @Test fun aContentLengthBeyondThirtyTwoBitsIsTooLarge() {
    val dialer = FakeDialer().apply {
      serve = { answer(it, "HTTP/1.1 200 OK\r\nContent-Length: 3000000000\r\n\r\n{}") }
    }
    assertEquals(
      "too_large",
      MeshTransport(dialer) {}.exchangeNow(MACHINE_A, "GET", "/api/mesh/update").failureCode,
    )
  }

  @Test fun aBodyThatIsNotUtf8Fails() {
    val dialer = FakeDialer()
    dialer.serve = { peer ->
      val head = java.io.ByteArrayOutputStream()
      val one = java.nio.ByteBuffer.allocate(1)
      while (!head.toByteArray().endsWithHeadEnd()) {
        one.clear()
        if (peer.channel.read(one) <= 0) break
        head.write(one.array()[0].toInt())
      }
      peer.write(
        "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n".toByteArray() +
          byteArrayOf(0xFF.toByte(), 0xFE.toByte())
      )
      peer.close()
    }
    assertEquals(
      "protocol",
      MeshTransport(dialer) {
      }.exchangeNow(MACHINE_A, "GET", "/.well-known/noli/environment").failureCode
    )
  }

  @Test fun anAnswerOverTheLimitFails() {
    val dialer = FakeDialer()
    val transport = MeshTransport(dialer) {}
    dialer.serve =
      { answer(it, "HTTP/1.1 200 OK\r\nContent-Length: 300000\r\n\r\n" + "x".repeat(300_000)) }
    assertEquals(
      "too_large",
      transport.exchangeNow(MACHINE_A, "GET", "/api/mesh/update").failureCode
    )
    // Headers that never end are bounded too.
    dialer.serve = { answer(it, "HTTP/1.1 200 OK\r\n" + "X-A: b\r\n".repeat(40_000)) }
    assertEquals(
      "too_large",
      transport.exchangeNow(MACHINE_A, "GET", "/api/mesh/update").failureCode
    )
  }

  @Test fun aHugeChunkSizeIsRefusedNotTrusted() {
    // A size near the integer limit must never reach offset arithmetic; one over the limit is too large.
    for (size in listOf("7fffffff", "ffffffff", "40001", "7fffffffffffffff")) {
      val dialer = FakeDialer().apply {
        serve = { answer(it, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n$size\r\nabc") }
      }
      val code = MeshTransport(dialer) {
      }.exchangeNow(MACHINE_A, "GET", "/api/mesh/update").failureCode
      assertTrue("$size: $code", code == "too_large" || code == "protocol")
    }
  }

  @Test fun aChunkThatCannotFitIsRefusedAtOnce() {
    // Under the limit alone, but not after the head: refused before its data, while the machine
    // keeps the stream open, rather than waiting for bytes that could never fit.
    val dialer = FakeDialer().apply {
      serve = { peer ->
        val head = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3fff0\r\nabc"
        answerAndHold(peer, head)
      }
    }
    val started = System.nanoTime()
    val code = MeshTransport(dialer) {
    }.exchangeNow(MACHINE_A, "GET", "/api/mesh/update").failureCode
    assertEquals("too_large", code)
    assertTrue("refused at once", System.nanoTime() - started < 3_000_000_000L)
  }

  @Test fun anAnswerInTinyPiecesIsReadWhole() {
    // One byte at a time, a chunked answer still decodes (the parser keeps its place).
    val raw =
      "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" +
        "4\r\nwiki\r\n5;x=1\r\npedia\r\n0\r\nTrailer: y\r\n\r\n"
    val dialer = FakeDialer()
    dialer.serve = { peer ->
      readRequest(peer)
      for (byte in raw.toByteArray()) peer.write(byteArrayOf(byte))
      peer.close()
    }
    val response = MeshTransport(dialer) {
    }.exchangeNow(MACHINE_A, "GET", "/api/mesh/update").getOrThrow()
    assertEquals(200, response.status)
    assertEquals("wikipedia", response.body)
  }

  @Test fun aMachineThatNeverFinishesTimesOutWhileItKeepsSending() {
    val dialer = FakeDialer()
    dialer.serve = { peer ->
      readRequest(peer)
      try {
        peer.write("HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\n".toByteArray())
        repeat(2_000) {
          peer.write(byteArrayOf(0x41))
          Thread.sleep(1)
        }
      } catch (ignored: java.io.IOException) {
        // The exchange gave up.
      }
      peer.close()
    }
    val transport =
      MeshTransport(dialer, MeshTransport.Options(exchange = MeshExchangeLimits(timeoutMs = 300))) {
      }
    val started = System.nanoTime()
    assertEquals(
      "unavailable",
      transport.exchangeNow(MACHINE_A, "GET", "/api/mesh/update").failureCode
    )
    assertTrue((System.nanoTime() - started) / 1_000_000 < 1_500)
  }

  @Test fun aSilentMachineTimesOut() {
    val dialer = FakeDialer()
    dialer.serve = { peer ->
      Thread.sleep(2_000)
      peer.close()
    }
    val transport =
      MeshTransport(
        dialer,
        MeshTransport.Options(exchange = MeshExchangeLimits(timeoutMs = 300))
      ) {
      }
    val started = System.nanoTime()
    assertEquals(
      "unavailable",
      transport.exchangeNow(MACHINE_A, "GET", "/api/mesh/update").failureCode
    )
    assertTrue((System.nanoTime() - started) / 1_000_000 < 1_500)
    assertEquals(1, dialer.dials.single().stream.closes.get())
  }

  @Test fun theBackgroundEndsAnExchangeInFlight() {
    val dialer = FakeDialer()
    val closed = CountDownLatch(1)
    dialer.serve = { peer ->
      peer.read(10)
      peer.readToEnd()
      peer.close()
      closed.countDown()
    }
    val transport = MeshTransport(dialer) {}
    val done = CountDownLatch(1)
    var outcome: Result<MeshExchangeResponse>? = null
    transport.exchange(MACHINE_A, MeshExchangeRequest("GET", "/api/mesh/update", null)) {
      outcome = it
      done.countDown()
    }
    assertTrue(eventually { dialer.dials.size == 1 })
    Thread.sleep(100)
    transport.enterBackground()
    assertTrue("it ends within a watchdog slice", done.await(2, TimeUnit.SECONDS))
    assertEquals("cancelled", outcome?.failureCode)
    assertTrue("the exchange's stream is closed", closed.await(5, TimeUnit.SECONDS))
  }

  @Test fun guardDetectionIsStrict() {
    // Lenient forms org.json would read are not a guard.
    for (body in listOf(
      "{\"forwardedGuard\":true}garbage",
      "{'forwardedGuard':true}",
      "{forwardedGuard:true}",
      "{\"forwardedGuard\":true,}",
      "{\"forwardedGuard\":true;\"a\":1}",
      "{\"forwardedGuard\":True}",
      "{\"forwardedGuard\":true",
      "{\"a\":" + "[".repeat(100) + "]".repeat(100) + ",\"forwardedGuard\":true}",
      "{\"nested\":{\"forwardedGuard\":true}}",
      "{\"forwardedGuard\":true,\"forwardedGuard\":false}",
      "{\"forwarded\\u+047uard\":true}",
      "{\"forwarded\\u-047uard\":true}",
      "{\"forwarded\\u004Guard\":true}",
    )) {
      assertFalse(body, MeshTransport.carriesGuard(body))
    }
    for (body in listOf(
      " {\"bearerToken\":\"t\\u00e9\\n\",\"protocolVersions\":[2,-1.5e3],\"x\":null,\"forwardedGuard\":true} ",
      "{\"forwardedGuard\":false,\"forwardedGuard\":true}",
      "{\"forwarded\\u0047uard\":true}",
    )) {
      assertTrue(body, MeshTransport.carriesGuard(body))
    }
  }

  @Test fun guardDetection() {
    assertTrue(MeshTransport.carriesGuard("{\"bearerToken\":\"t\",\"forwardedGuard\":true}"))
    assertFalse(MeshTransport.carriesGuard("{\"bearerToken\":\"t\"}"))
    assertFalse(MeshTransport.carriesGuard("{\"forwardedGuard\":1}"))
    assertFalse(MeshTransport.carriesGuard("{\"forwardedGuard\":\"true\"}"))
    assertFalse(MeshTransport.carriesGuard("{\"forwardedGuard\":false}"))
    assertFalse(MeshTransport.carriesGuard("[true]"))
    assertFalse(MeshTransport.carriesGuard("not json"))
  }
}
