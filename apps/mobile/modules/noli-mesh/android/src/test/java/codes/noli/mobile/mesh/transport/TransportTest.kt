package codes.noli.mobile.mesh.transport

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.Socket
import java.net.InetSocketAddress
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Listener modes, the forwarded guard, epochs and per-machine concurrency (`.noli-port/PORT-PLAN.md` §5.2). */
class TransportTest {
  private val transports = ArrayList<MeshTransport>()

  private fun track(transport: MeshTransport) = transport.also { transports += it }

  /**
   * Takes a port a listener just closed. `cancel` waits, bounded, for it to be let go; a loaded
   * runner can outlast that, so the bind is tried again for up to a second.
   */
  private fun takePort(port: Int): java.net.ServerSocket {
    repeat(100) {
      try {
        return takePortOnce(port)
      } catch (ignored: java.net.BindException) {
        Thread.sleep(10)
      }
    }
    return takePortOnce(port)
  }

  private fun takePortOnce(port: Int): java.net.ServerSocket =
    java.net.ServerSocket(port, 50, java.net.InetAddress.getByName("127.0.0.1"))

  @After fun tearDown() = transports.forEach { it.shutdown() }

  @Test fun aListenerStartsRefusingAndNeverDials() {
    val dialer = FakeDialer()
    val transport = track(MeshTransport(dialer) {})
    val bound = transport.bind(MACHINE_A)
    assertEquals(MeshListenerMode.REFUSING, bound.mode)
    assertNotEquals(0, bound.port)
    connectLoopback(bound.port).use { client ->
      client.getOutputStream().write("GET / HTTP/1.1\r\n\r\n".toByteArray())
      assertEquals(
        "a refusing listener closes each connection at once",
        0,
        client.readToEnd()!!.size
      )
    }
    assertTrue("nothing is dialled for a refusing listener", dialer.dials.isEmpty())
  }

  @Test fun aListenerCannotBeReachedFromAnotherInterface() {
    // Loopback only: no other host on the network can open a listener's port.
    val transport = track(forwardingTransport(FakeDialer()))
    val port = transport.listeners().first().port
    fun reaches(
      address: java.net.InetAddress,
      to: Int
    ) = try {
      Socket().use { it.connect(InetSocketAddress(address, to), 1_000) }
      true
    } catch (refused: java.io.IOException) {
      false
    }
    assertTrue(
      "not reachable on loopback",
      reaches(java.net.InetAddress.getByName("127.0.0.1"), port)
    )
    val addresses =
      java.net.NetworkInterface.getNetworkInterfaces().toList()
        .filter { it.isUp && !it.isLoopback }
        .flatMap { it.inetAddresses.toList() }
        .filterIsInstance<java.net.Inet4Address>()
    org.junit.Assume.assumeTrue("no interface other than loopback to try", addresses.isNotEmpty())
    // The positive control: a listener on every interface must be reachable through an address
    // before that address's refusal proves anything. Its backlog holds a connection per address.
    java.net.ServerSocket(
      0,
      128,
      java.net.InetAddress.getByAddress(byteArrayOf(0, 0, 0, 0))
    ).use { control ->
      val reachable = addresses.filter { reaches(it, control.localPort) }
      org.junit.Assume.assumeTrue(
        "a listener on every interface wasn't reachable through $addresses either (no route)",
        reachable.isNotEmpty(),
      )
      for (address in reachable) assertFalse("reachable on $address", reaches(address, port))
    }
  }

  @Test fun bindingTwiceKeepsOneListener() {
    val transport = track(MeshTransport(FakeDialer()) {})
    assertEquals(transport.bind(MACHINE_A).port, transport.bind(MACHINE_A).port)
    assertEquals(1, transport.listeners().size)
    assertEquals(
      "invalid_argument",
      runCatching {
        transport.bind("not-an-instance")
      }.failureCode
    )
  }

  @Test fun forwardingNeedsAFreshGuardedGrant() {
    val dialer = FakeDialer()
    val transport = track(MeshTransport(dialer) {})
    transport.bind(MACHINE_A)
    fun refused(code: String) {
      assertEquals(code, runCatching { transport.setForwarding(MACHINE_A, true) }.failureCode)
      assertEquals(MeshListenerMode.REFUSING, transport.listeners().first().mode)
    }
    refused("no_guard")
    // A grant without the guard, or with anything but the literal true, does not count.
    for (reply in listOf(
      grantResponse(false),
      grantResponse(true, "1"),
      grantResponse(true, "\"true\"")
    )) {
      dialer.serve = { answer(it, reply) }
      assertEquals(
        200,
        transport.exchangeNow(
          MACHINE_A,
          "POST",
          MeshExchangeRequest.SESSION_PATH,
          "{}"
        ).getOrThrow().status
      )
      refused("no_guard")
    }
    // Another status does not count either.
    dialer.serve = { answer(it, "HTTP/1.1 409 Conflict\r\ncontent-length: 2\r\n\r\n{}") }
    assertEquals(
      409,
      transport.exchangeNow(
        MACHINE_A,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).getOrThrow().status
    )
    refused("no_guard")
    // A guarded grant does, in this epoch only.
    dialer.serve = { answer(it, grantResponse(true)) }
    assertEquals(
      200,
      transport.exchangeNow(
        MACHINE_A,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).getOrThrow().status
    )
    assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(MACHINE_A, true).mode)

    transport.enterBackground()
    assertEquals(
      "the background stops forwarding",
      MeshListenerMode.REFUSING,
      transport.listeners().first().mode
    )
    refused("background")
    transport.enterForeground(rebind = false, requestedAt = transport.currentEpoch)
    refused("no_guard") // the grant from before the background no longer counts
    assertEquals(
      200,
      transport.exchangeNow(
        MACHINE_A,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).getOrThrow().status
    )
    assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(MACHINE_A, true).mode)
  }

  @Test fun noForwardingWithoutAForwardedDial() {
    val dialer = FakeDialer().apply { forwardedDialAvailable = false }
    dialer.serve = { answer(it, grantResponse(true)) }
    val transport = track(MeshTransport(dialer) {})
    transport.bind(MACHINE_A)
    assertEquals(
      200,
      transport.exchangeNow(
        MACHINE_A,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).getOrThrow().status
    )
    assertEquals(
      "unsupported",
      runCatching {
        transport.setForwarding(MACHINE_A, true)
      }.failureCode
    )
  }

  @Test fun anAnswerWithoutTheGuardSendsAForwardingListenerBackToRefusing() {
    val dialer = FakeDialer()
    val events = Collections.synchronizedList(ArrayList<MeshMachineEvent>())
    val transport = track(forwardingTransport(dialer) { events += it })
    val ready = CountDownLatch(1)
    dialer.serve = { peer ->
      if (peer.forwarded) {
        ready.countDown()
        peer.readToEnd()
        peer.close()
      } else {
        answer(peer, grantResponse(false))
      }
    }
    connectLoopback(transport.listeners().first().port).use { client ->
      client.getOutputStream().write(1)
      assertTrue(ready.await(5, TimeUnit.SECONDS))
      assertEquals(
        200,
        transport.exchangeNow(
          MACHINE_A,
          "POST",
          MeshExchangeRequest.SESSION_PATH,
          "{}"
        ).getOrThrow().status
      )
      assertEquals(MeshListenerMode.REFUSING, transport.listeners().first().mode)
      assertNotNull("its open connections close too", client.readToEnd())
    }
    assertEquals(listOf("guard_lost"), events.map { it.reason })
  }

  @Test fun anUnreachableMachineKeepsItsMode() {
    // Offline is not a verdict: only an answer without the guard, or a denial, changes the mode.
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer))
    dialer.fail(MACHINE_A, MeshFailure("unavailable", "offline"))
    assertEquals(
      "unavailable",
      transport.exchangeNow(
        MACHINE_A,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).failureCode
    )
    assertEquals(MeshListenerMode.FORWARDING, transport.listeners().first().mode)
  }

  @Test fun aDeniedExchangeStopsForwarding() {
    val dialer = FakeDialer()
    val events = Collections.synchronizedList(ArrayList<MeshMachineEvent>())
    val transport = track(forwardingTransport(dialer) { events += it })
    dialer.fail(MACHINE_A, MeshFailure.denied())
    assertEquals(
      "denied",
      transport.exchangeNow(
        MACHINE_A,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).failureCode
    )
    assertEquals(MeshListenerMode.REFUSING, transport.listeners().first().mode)
    assertEquals(listOf("denied"), events.map { it.reason })
  }

  @Test fun workFromAnOlderEpochIsAbandoned() {
    val dialer = FakeDialer()
    dialer.serve = { answer(it, grantResponse(true)) }
    val transport = track(MeshTransport(dialer) {})
    transport.bind(MACHINE_A)
    dialer.hold(MACHINE_A)
    val done = CountDownLatch(2)
    var exchanged: Result<MeshExchangeResponse>? = null
    var waited: Result<Unit>? = null
    transport.exchange(
      MACHINE_A,
      MeshExchangeRequest("POST", MeshExchangeRequest.SESSION_PATH, "{}")
    ) {
      exchanged = it
      done.countDown()
    }
    transport.waitReady(MACHINE_A, 1_000) {
      waited = it
      done.countDown()
    }
    assertTrue(eventually { transport.inFlight(MACHINE_A) == 2 })
    transport.enterBackground()
    dialer.release(MACHINE_A, 2)
    assertTrue(done.await(5, TimeUnit.SECONDS))
    assertEquals(
      "an exchange from before the background is discarded",
      "cancelled",
      exchanged?.failureCode
    )
    assertEquals("cancelled", waited?.failureCode)
    transport.enterForeground(rebind = false, requestedAt = transport.currentEpoch)
    assertEquals(
      "its grant counts for nothing",
      "no_guard",
      runCatching {
        transport.setForwarding(MACHINE_A, true)
      }.failureCode
    )
  }

  @Test fun aStaleForegroundNeverReopensTheTransport() {
    // Background, foreground observed, background again: the worker then
    // runs the queued foreground late. It must not commit.
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer))
    transport.enterBackground()
    val requestedAt = transport.currentEpoch
    transport.enterBackground()
    assertNull(transport.enterForeground(rebind = false, requestedAt = requestedAt))
    assertEquals(false, transport.isForeground)
    dialer.serve = { answer(it, grantResponse(true)) }
    assertEquals(
      200,
      transport.exchangeNow(
        MACHINE_A,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).getOrThrow().status
    )
    assertEquals("background", runCatching { transport.setForwarding(MACHINE_A, true) }.failureCode)
    assertNotNull(transport.enterForeground(rebind = false, requestedAt = transport.currentEpoch))
    assertTrue(transport.isForeground)
  }

  @Test fun aStaleDenialDoesNotRevokeANewerGrant() {
    val dialer = FakeDialer()
    val events = Collections.synchronizedList(ArrayList<MeshMachineEvent>())
    val transport = track(forwardingTransport(dialer) { events += it })
    // A forwarded dial from before the background is still out when the app comes back.
    dialer.holdForwarded(MACHINE_A)
    connectLoopback(transport.listeners().first().port).use { early ->
      early.getOutputStream().write(1)
      assertTrue(eventually { transport.inFlight(MACHINE_A) == 1 })
      transport.enterBackground()
      transport.enterForeground(rebind = false, requestedAt = transport.currentEpoch)
      dialer.serve = { answer(it, grantResponse(true)) }
      assertEquals(
        200,
        transport.exchangeNow(
          MACHINE_A,
          "POST",
          MeshExchangeRequest.SESSION_PATH,
          "{}"
        ).getOrThrow().status
      )
      assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(MACHINE_A, true).mode)
      // Now the old dial comes back denied: it belongs to an older epoch and changes nothing.
      dialer.failForwarded(MACHINE_A, MeshFailure.denied())
      dialer.releaseForwarded(MACHINE_A)
      assertTrue(eventually { transport.inFlight(MACHINE_A) == 0 })
      assertEquals(MeshListenerMode.FORWARDING, transport.listeners().first().mode)
      assertTrue(events.isEmpty())
      assertNotNull(early.readToEnd())
    }
  }

  @Test fun anExchangeWhoseDialCompletesLateSendsNothing() {
    val dialer = FakeDialer()
    val transport = track(MeshTransport(dialer) {})
    val received = CountDownLatch(1)
    var bytes: ByteArray? = null
    dialer.serve = { peer ->
      bytes = peer.readToEnd()
      peer.close()
      received.countDown()
    }
    dialer.hold(MACHINE_A)
    val done = CountDownLatch(1)
    var outcome: Result<MeshExchangeResponse>? = null
    transport.exchange(
      MACHINE_A,
      MeshExchangeRequest("POST", MeshExchangeRequest.UPDATE_PATH, null)
    ) {
      outcome = it
      done.countDown()
    }
    assertTrue(eventually { transport.inFlight(MACHINE_A) == 1 })
    transport.enterBackground()
    dialer.release(MACHINE_A)
    assertTrue(done.await(5, TimeUnit.SECONDS))
    assertTrue(received.await(5, TimeUnit.SECONDS))
    assertEquals("cancelled", outcome?.failureCode)
    assertEquals(
      "a request on this phone's identity never leaves after a background",
      0,
      bytes?.size
    )
  }

  @Test fun aConnectionOnItsLaneIsNotDialledOnceItsGrantIsGone() {
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer))
    val revoked = CountDownLatch(1)
    val resume = CountDownLatch(1)
    // The listener stops forwarding as the connection's lane starts, and its connections are not
    // closed yet: the grant is gone while the connection itself is still open.
    // Held well past the checks below, which must see the lane's own close, not this one's.
    transport.beforeClosingForTests = {
      revoked.countDown()
      resume.await(30, TimeUnit.SECONDS)
    }
    transport.beforeForwardedDialForTests = {
      Thread { transport.setForwarding(MACHINE_A, false) }.apply { isDaemon = true }.start()
      revoked.await(5, TimeUnit.SECONDS)
    }
    try {
      connectLoopback(transport.listeners().first().port).use { client ->
        assertTrue(revoked.await(5, TimeUnit.SECONDS))
        assertTrue(eventually { transport.inFlight(MACHINE_A) == 0 })
        assertEquals("never dialled", 0, dialer.dials.count { it.forwarded })
        // Closed by its own lane, before the paused revocation would have closed it.
        assertTrue(eventually { transport.openConnections(MACHINE_A) == 0 })
      }
    } finally {
      resume.countDown()
      transport.beforeForwardedDialForTests = null
      transport.beforeClosingForTests = null
    }
  }

  @Test fun otherAppsFillingAPortNeverStarveTheFollower() {
    // Forwarded dials have lanes of their own: connections that fill them never
    // block the session refresh that would notice a lost guard.
    val dialer = FakeDialer()
    val transport =
      track(forwardingTransport(dialer, options = MeshTransport.Options(laneLimit = 2)))
    dialer.holdForwarded(MACHINE_A)
    val port = transport.listeners().first().port
    val flood = List(4) { connectLoopback(port) }
    try {
      assertTrue(eventually { transport.lanes.inFlight(MACHINE_A) == 2 })
      dialer.serve = { answer(it, grantResponse(true)) }
      assertEquals(
        200,
        transport.exchangeNow(
          MACHINE_A,
          "POST",
          MeshExchangeRequest.SESSION_PATH,
          "{}"
        ).getOrThrow().status
      )
    } finally {
      dialer.serve = null
      dialer.releaseForwarded(MACHINE_A)
      dialer.releaseForwarded(MACHINE_A)
      flood.forEach { it.close() }
    }
  }

  /**
   * Serves session requests by body: `{"n":1}` is parked until [first] is
   * released, then answered with [firstAnswer]; anything else gets [otherAnswer] at once.
   */
  private fun parkFirstSession(
    dialer: FakeDialer,
    first: CountDownLatch,
    firstAnswer: String,
    otherAnswer: String
  ) {
    dialer.serve = { peer ->
      val request = readRequest(peer)
      if (request.endsWith("{\"n\":1}")) {
        first.await(10, TimeUnit.SECONDS)
        respond(peer, firstAnswer)
      } else {
        respond(peer, otherAnswer)
      }
    }
  }

  private fun session(
    transport: MeshTransport,
    number: Int,
    done: CountDownLatch
  ): AtomicReference<Result<MeshExchangeResponse>?> {
    val box = AtomicReference<Result<MeshExchangeResponse>?>(null)
    transport.exchange(
      MACHINE_A,
      MeshExchangeRequest("POST", MeshExchangeRequest.SESSION_PATH, "{\"n\":$number}")
    ) {
      box.set(it)
      done.countDown()
    }
    return box
  }

  @Test fun sessionAnswersApplyInTheOrderTheyWereAsked() {
    // An older guarded answer that arrives after a newer one without the guard changes nothing.
    val dialer = FakeDialer()
    val transport = track(MeshTransport(dialer) {})
    transport.bind(MACHINE_A)
    val releaseFirst = CountDownLatch(1)
    parkFirstSession(dialer, releaseFirst, grantResponse(true), grantResponse(false))
    val firstDone = CountDownLatch(1)
    val secondDone = CountDownLatch(1)
    val first = session(transport, 1, firstDone)
    val second = session(transport, 2, secondDone)
    assertTrue("the newer answer lands first", secondDone.await(5, TimeUnit.SECONDS))
    assertEquals(200, second.get()?.getOrNull()?.status)
    releaseFirst.countDown()
    assertTrue(firstDone.await(5, TimeUnit.SECONDS))
    assertEquals(
      "the older answer is not handed on as current",
      "cancelled",
      first.get()?.failureCode
    )
    assertEquals("no_guard", runCatching { transport.setForwarding(MACHINE_A, true) }.failureCode)
  }

  @Test fun aSessionInFlightAcrossADenialGrantsNothing() {
    for (forwardedDenial in listOf(false, true)) {
      val dialer = FakeDialer()
      val transport = forwardingTransport(dialer)
      val releaseFirst = CountDownLatch(1)
      parkFirstSession(dialer, releaseFirst, grantResponse(true), grantResponse(true))
      val firstDone = CountDownLatch(1)
      val first = session(transport, 1, firstDone)
      assertTrue("the refresh is out", eventually { dialer.dials.size == 2 })
      // The machine denies this phone before the refresh's answer arrives.
      if (forwardedDenial) {
        dialer.failForwarded(MACHINE_A, MeshFailure.denied())
        connectLoopback(transport.listeners().first().port).use { client ->
          client.getOutputStream().write("GET / HTTP/1.1\r\n\r\n".toByteArray())
          client.readToEnd()
        }
      } else {
        dialer.fail(MACHINE_A, MeshFailure.denied())
        assertEquals(
          "denied",
          transport.exchangeNow(
            MACHINE_A,
            "POST",
            MeshExchangeRequest.SESSION_PATH,
            "{}"
          ).failureCode
        )
      }
      assertTrue(eventually { transport.listeners().first().mode == MeshListenerMode.REFUSING })
      releaseFirst.countDown()
      assertTrue(firstDone.await(5, TimeUnit.SECONDS))
      assertEquals("forwarded: $forwardedDenial", "cancelled", first.get()?.failureCode)
      assertEquals("no_guard", runCatching { transport.setForwarding(MACHINE_A, true) }.failureCode)
      transport.shutdown()
    }
  }

  @Test fun aMalformedSessionAnswerWithdrawsTheGrant() {
    for (raw in listOf(
      "HTTP/1.1 200 OK\r\nContent-Length: x\r\n\r\n{}",
      "HTTP/1.1 200 OK\r\nContent-Length: 300000\r\n\r\n" + " ".repeat(300_000)
    )) {
      val dialer = FakeDialer()
      val events = Collections.synchronizedList(ArrayList<MeshMachineEvent>())
      val transport = track(forwardingTransport(dialer) { events += it })
      dialer.serve = { answer(it, raw) }
      val code = transport.exchangeNow(
        MACHINE_A,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).failureCode
      assertTrue("$code", code == "protocol" || code == "too_large")
      assertEquals(
        "an answer it cannot read carries no guard",
        MeshListenerMode.REFUSING,
        transport.listeners().first().mode
      )
      assertEquals(listOf("guard_lost"), events.map { it.reason })
    }
  }

  @Test fun anAnswerWithoutTheGuardLeavesNewerSessionsStanding() {
    // Session 1 comes back without the guard while session 2 is still out: 2 is
    // newer, so its guarded answer grants again.
    val dialer = FakeDialer()
    val transport = track(MeshTransport(dialer) {})
    transport.bind(MACHINE_A)
    val releaseSecond = CountDownLatch(1)
    dialer.serve = { peer ->
      if (readRequest(peer).endsWith("{\"n\":2}")) {
        releaseSecond.await(10, TimeUnit.SECONDS)
        respond(peer, grantResponse(true))
      } else {
        respond(peer, grantResponse(false))
      }
    }
    dialer.hold(MACHINE_A)
    val firstDone = CountDownLatch(1)
    val secondDone = CountDownLatch(1)
    val first = session(transport, 1, firstDone)
    val second = session(transport, 2, secondDone)
    assertTrue("both are numbered and out", eventually { dialer.waiting.get() == 2 })
    dialer.release(MACHINE_A, 2)
    assertTrue(firstDone.await(5, TimeUnit.SECONDS))
    assertEquals(200, first.get()?.getOrNull()?.status)
    releaseSecond.countDown()
    assertTrue(secondDone.await(5, TimeUnit.SECONDS))
    assertEquals("the newer answer still counts", 200, second.get()?.getOrNull()?.status)
    assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(MACHINE_A, true).mode)
  }

  @Test fun denialsFromBeforeAForgetRevokeNothingAfterIt() {
    // A forwarded dial and an exchange are both out when the machine is forgotten
    // and granted again in the same epoch; both then come back denied.
    val dialer = FakeDialer()
    val events = Collections.synchronizedList(ArrayList<MeshMachineEvent>())
    val transport = track(forwardingTransport(dialer) { events += it })
    dialer.holdForwarded(MACHINE_A)
    connectLoopback(transport.listeners().first().port).use { early ->
      early.getOutputStream().write(1)
      assertTrue("the dial has begun", eventually { dialer.forwardedWaiting.get() == 1 })
      dialer.holdNext(MACHINE_A)
      val staleDone = CountDownLatch(1)
      val stale = AtomicReference<Result<MeshExchangeResponse>?>(null)
      transport.exchange(
        MACHINE_A,
        MeshExchangeRequest("GET", MeshExchangeRequest.UPDATE_PATH, null)
      ) {
        stale.set(it)
        staleDone.countDown()
      }
      assertTrue(eventually { dialer.waiting.get() == 1 })
      transport.invalidate(MACHINE_A)
      dialer.serve = { answer(it, grantResponse(true)) }
      assertEquals(
        200,
        transport.exchangeNow(
          MACHINE_A,
          "POST",
          MeshExchangeRequest.SESSION_PATH,
          "{}"
        ).getOrThrow().status
      )
      assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(MACHINE_A, true).mode)
      dialer.fail(MACHINE_A, MeshFailure.denied())
      dialer.releaseHeld(MACHINE_A)
      assertTrue(staleDone.await(5, TimeUnit.SECONDS))
      assertEquals(
        "a stale denial is not this machine's word",
        "cancelled",
        stale.get()?.failureCode
      )
      dialer.failForwarded(MACHINE_A, MeshFailure.denied())
      dialer.releaseForwarded(MACHINE_A)
      assertTrue(eventually { transport.inFlight(MACHINE_A) == 0 })
      assertEquals(
        "stale denials revoke nothing",
        MeshListenerMode.FORWARDING,
        transport.listeners().first().mode
      )
      assertTrue(events.isEmpty())
      assertNotNull(early.readToEnd())
    }
  }

  @Test fun nothingGrantsWhileAForgetIsPending() {
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer, listOf(MACHINE_A, MACHINE_B)))
    dialer.serve = { answer(it, grantResponse(true)) }
    transport.fence(MACHINE_A)
    assertEquals(
      MeshListenerMode.REFUSING,
      transport.listeners().first {
        it.instanceId == MACHINE_A
      }.mode
    )
    // The forget waits in the queue; the machine, still paired, answers a session with the guard.
    assertEquals(
      "cancelled",
      transport.exchangeNow(MACHINE_A, "POST", MeshExchangeRequest.SESSION_PATH, "{}").failureCode,
    )
    assertEquals("no_guard", runCatching { transport.setForwarding(MACHINE_A, true) }.failureCode)
    assertEquals(
      "only the forgotten machine",
      MeshListenerMode.FORWARDING,
      transport.setForwarding(MACHINE_B, true).mode,
    )
    // A session asked while it was pending and answered after it ran grants nothing either.
    dialer.holdNext(MACHINE_A)
    val lateDone = CountDownLatch(1)
    val late = session(transport, 1, lateDone)
    assertTrue(eventually { dialer.waiting.get() == 1 })
    transport.unfence(MACHINE_A)
    dialer.releaseHeld(MACHINE_A)
    assertTrue(lateDone.await(5, TimeUnit.SECONDS))
    assertEquals("cancelled", late.get()?.failureCode)
    assertEquals("no_guard", runCatching { transport.setForwarding(MACHINE_A, true) }.failureCode)
    // Only a session asked after it grants again.
    assertEquals(
      200,
      transport.exchangeNow(
        MACHINE_A,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).getOrThrow().status,
    )
    assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(MACHINE_A, true).mode)
  }

  @Test fun aResetFencesEveryMachine() {
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer, listOf(MACHINE_A, MACHINE_B)))
    dialer.serve = { answer(it, grantResponse(true)) }
    transport.fence(null)
    assertTrue(transport.listeners().all { it.mode == MeshListenerMode.REFUSING })
    assertEquals(
      "cancelled",
      transport.exchangeNow(MACHINE_B, "POST", MeshExchangeRequest.SESSION_PATH, "{}").failureCode,
    )
    transport.unfence(null)
    assertEquals(
      200,
      transport.exchangeNow(
        MACHINE_B,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).getOrThrow().status,
    )
    assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(MACHINE_B, true).mode)
  }

  @Test fun aDenialFromBeforeAWithdrawnGuardRevokesNothingGrantedSince() {
    // A dial made under a grant the machine withdrew comes back denied after a new grant.
    val dialer = FakeDialer()
    val events = Collections.synchronizedList(ArrayList<MeshMachineEvent>())
    val transport = track(forwardingTransport(dialer) { events += it })
    dialer.holdForwarded(MACHINE_A)
    connectLoopback(transport.listeners().first().port).use { client ->
      client.getOutputStream().write(1)
      assertTrue(eventually { dialer.forwardedWaiting.get() == 1 })
      dialer.serve = { answer(it, grantResponse(false)) }
      transport.exchangeNow(MACHINE_A, "POST", MeshExchangeRequest.SESSION_PATH, "{}").getOrThrow()
      dialer.serve = { answer(it, grantResponse(true)) }
      transport.exchangeNow(MACHINE_A, "POST", MeshExchangeRequest.SESSION_PATH, "{}").getOrThrow()
      assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(MACHINE_A, true).mode)
      dialer.failForwarded(MACHINE_A, MeshFailure.denied())
      dialer.releaseForwarded(MACHINE_A)
      assertTrue(eventually { transport.inFlight(MACHINE_A) == 0 })
      assertEquals(MeshListenerMode.FORWARDING, transport.listeners().first().mode)
      assertEquals(listOf("guard_lost"), events.map { it.reason })
    }
  }

  @Test fun aForwardedDenialIsAnnouncedAfterForwardingStopped() {
    // A forwarded dial has no caller: its denial reaches the follower even if the listener
    // stopped forwarding while it was out.
    val dialer = FakeDialer()
    val events = Collections.synchronizedList(ArrayList<MeshMachineEvent>())
    val transport = track(forwardingTransport(dialer) { events += it })
    dialer.holdForwarded(MACHINE_A)
    connectLoopback(transport.listeners().first().port).use { client ->
      client.getOutputStream().write(1)
      assertTrue(eventually { dialer.forwardedWaiting.get() == 1 })
      transport.setForwarding(MACHINE_A, false)
      dialer.failForwarded(MACHINE_A, MeshFailure.denied())
      dialer.releaseForwarded(MACHINE_A)
      assertTrue(eventually { events.map { it.reason } == listOf("denied") })
    }
  }

  @Test fun aLateDialFromBeforeAForgetIsNeverAttached() {
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer))
    dialer.holdForwarded(MACHINE_A)
    connectLoopback(transport.listeners().first().port).use { early ->
      early.getOutputStream().write(1)
      assertTrue("the dial has begun", eventually { dialer.forwardedWaiting.get() == 1 })
      transport.invalidate(MACHINE_A)
      dialer.serve = { answer(it, grantResponse(true)) }
      assertEquals(
        200,
        transport.exchangeNow(
          MACHINE_A,
          "POST",
          MeshExchangeRequest.SESSION_PATH,
          "{}"
        ).getOrThrow().status
      )
      assertEquals(MeshListenerMode.FORWARDING, transport.setForwarding(MACHINE_A, true).mode)
      dialer.serve = null
      dialer.releaseForwarded(MACHINE_A)
      assertTrue(eventually { transport.inFlight(MACHINE_A) == 0 })
      val late = dialer.dials.last { it.forwarded }
      assertTrue(
        "the late stream is closed, not bridged",
        eventually {
          late.stream.closes.get() ==
            1
        }
      )
      assertEquals(0, late.read(1).size)
      late.close()
    }
  }

  @Test fun aDeniedDialClosesTheOtherConnectionsWithoutWaitingForItsClient() {
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer))
    val bridged = CountDownLatch(1)
    dialer.serve = { peer ->
      peer.read(1)
      bridged.countDown()
      peer.readToEnd()
      peer.close()
    }
    val port = transport.listeners().first().port
    connectLoopback(port).use { other ->
      other.getOutputStream().write(1)
      // Bridged before any dial is denied.
      assertTrue(bridged.await(5, TimeUnit.SECONDS))
      dialer.failForwarded(MACHINE_A, MeshFailure.denied())
      // This client sends and then neither reads nor closes: its answer waits for it.
      connectLoopback(port).use { denied ->
        denied.getOutputStream().write(2)
        val started = System.nanoTime()
        assertNotNull(other.readToEnd())
        val elapsedMs = (System.nanoTime() - started) / 1_000_000
        assertTrue(
          "closed after $elapsedMs ms, before the denied one's answer drains",
          elapsedMs < 400
        )
        val reply = String(denied.readToEnd()!!)
        assertTrue(reply, reply.startsWith("HTTP/1.1 403 "))
      }
    }
  }

  @Test fun aForegroundCommitsOnlyFromTheEpochItWasAskedIn() {
    val transport = track(MeshTransport(FakeDialer()) {})
    assertFalse(
      "already in the foreground",
      transport.foregroundWouldCommit(transport.currentEpoch)
    )
    transport.enterBackground()
    val asked = transport.currentEpoch
    assertTrue(transport.foregroundWouldCommit(asked))
    assertFalse(transport.foregroundWouldCommit(asked - 1))
    transport.enterBackground()
    assertFalse("a background came since", transport.foregroundWouldCommit(asked))
  }

  @Test fun lifecycleAnnouncementsNeverGoBack() {
    val gate = MeshEpochGate()
    val sent = ArrayList<Long>()
    for (epoch in listOf(2L, 3L, 3L, 1L, 5L, 4L)) gate.send(epoch) { sent += epoch }
    assertEquals(listOf(2L, 3L, 5L), sent)
  }

  @Test fun aBackgroundWaitsForATeardownAlreadyUnderWay() {
    // One thread stops forwarding and is held between deciding and closing; the
    // background on another thread must still close the connection before it returns.
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer))
    val ready = CountDownLatch(1)
    dialer.serve = { peer ->
      peer.read(1)
      ready.countDown()
      peer.readToEnd()
      peer.close()
    }
    connectLoopback(transport.listeners().first().port).use { client ->
      client.getOutputStream().write(1)
      assertTrue(ready.await(5, TimeUnit.SECONDS))
      val open = transport.forwardersForTests(MACHINE_A)
      assertEquals(1, open.size)
      val held = CountDownLatch(1)
      val reached = CountDownLatch(1)
      transport.beforeClosingForTests = {
        reached.countDown()
        held.await(10, TimeUnit.SECONDS)
      }
      val refusing = Thread { transport.setForwarding(MACHINE_A, false) }.apply { start() }
      assertTrue(reached.await(5, TimeUnit.SECONDS))
      transport.beforeClosingForTests = null
      transport.enterBackground()
      assertTrue("the background returned with a connection still open", open.all { it.isClosed })
      held.countDown()
      refusing.join()
    }
  }

  @Test fun invalidatingAMachineDropsItsGrantAndConnections() {
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer, machines = listOf(MACHINE_A, MACHINE_B)))
    transport.invalidate(MACHINE_A)
    val modes = transport.listeners().associate { it.instanceId to it.mode }
    assertEquals(MeshListenerMode.REFUSING, modes[MACHINE_A])
    assertEquals("only the forgotten machine", MeshListenerMode.FORWARDING, modes[MACHINE_B])
    assertEquals("no_guard", runCatching { transport.setForwarding(MACHINE_A, true) }.failureCode)
    transport.invalidate(null)
    assertTrue(
      "a reset drops every grant",
      transport.listeners().all {
        it.mode ==
          MeshListenerMode.REFUSING
      }
    )
    val (foreground, _, listeners) = transport.snapshot()
    assertTrue(foreground)
    assertEquals(2, listeners.size)
  }

  @Test fun aReplayedStartMovesNothing() {
    // A foreground for a transport that never left it (a lifecycle replaying its
    // start) commits nothing: no epoch move, no lost grant, nothing abandoned.
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer))
    val epoch = transport.currentEpoch
    assertNull(transport.enterForeground(rebind = false, requestedAt = epoch))
    assertEquals(epoch, transport.currentEpoch)
    assertEquals(MeshListenerMode.FORWARDING, transport.listeners().first().mode)
    dialer.serve = { peer ->
      peer.read(1)
      peer.write(byteArrayOf(2))
      peer.close()
    }
    connectLoopback(transport.listeners().first().port).use { client ->
      client.getOutputStream().write(1)
      assertArrayEquals("it still forwards", byteArrayOf(2), client.readToEnd())
    }
  }

  @Test fun oneSlowMachineNeverHoldsUpAnother() {
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer, machines = listOf(MACHINE_A, MACHINE_B)))
    dialer.hold(MACHINE_A)
    dialer.serve = { peer ->
      if (peer.forwarded) {
        peer.read(4)
        peer.write("pong".toByteArray())
        peer.close()
      } else {
        answer(peer, grantResponse(true))
      }
    }
    val ports = transport.listeners().associate { it.instanceId to it.port }
    // A's connections and exchange wait on its dial.
    val stuck = List(3) { connectLoopback(ports.getValue(MACHINE_A)) }
    val stuckDone = CountDownLatch(1)
    transport.exchange(
      MACHINE_A,
      MeshExchangeRequest("GET", MeshExchangeRequest.DESCRIPTOR_PATH, null)
    ) {
      stuckDone.countDown()
    }
    assertTrue(eventually { transport.inFlight(MACHINE_A) == 4 })

    // B forwards and exchanges at once.
    val started = System.nanoTime()
    connectLoopback(ports.getValue(MACHINE_B)).use { client ->
      client.getOutputStream().write("ping".toByteArray())
      assertEquals("pong", String(client.readToEnd()!!))
    }
    assertEquals(
      200,
      transport.exchangeNow(
        MACHINE_B,
        "POST",
        MeshExchangeRequest.SESSION_PATH,
        "{}"
      ).getOrThrow().status
    )
    assertTrue((System.nanoTime() - started) / 1_000_000 < 2_000)
    assertEquals("A is still waiting", 4, transport.inFlight(MACHINE_A))

    dialer.release(MACHINE_A, 4)
    assertTrue(stuckDone.await(5, TimeUnit.SECONDS))
    stuck.forEach { it.close() }
  }

  @Test fun aMachineAtItsLimitRefusesMoreWork() {
    val dialer = FakeDialer()
    val transport = track(MeshTransport(dialer, MeshTransport.Options(controlLaneLimit = 2)) {})
    transport.bind(MACHINE_A)
    transport.bind(MACHINE_B)
    dialer.hold(MACHINE_A)
    val results = Collections.synchronizedList(ArrayList<Result<Unit>>())
    repeat(3) { transport.waitReady(MACHINE_A, 1_000) { results += it } }
    assertTrue(eventually { results.size == 1 })
    assertEquals("busy", results.first().failureCode)
    val other = CountDownLatch(1)
    transport.waitReady(MACHINE_B, 1_000) { if (it.isSuccess) other.countDown() }
    assertTrue("another machine is not affected", other.await(2, TimeUnit.SECONDS))
    dialer.release(MACHINE_A, 2)
    assertTrue(eventually { results.size == 3 })
  }

  @Test fun theProcessKeepsItsListenersAcrossTheBackground() {
    val dialer = FakeDialer()
    val transport = track(forwardingTransport(dialer))
    val port = transport.listeners().first().port
    transport.enterBackground()
    // In the background the port stays this app's, and refuses.
    connectLoopback(port).use { assertEquals(0, it.readToEnd()!!.size) }
    val (_, listeners) = transport.enterForeground(
      rebind = false,
      requestedAt = transport.currentEpoch
    )!!
    assertEquals(port, listeners.first().port)
    assertNull(listeners.first().previousPort)
    assertEquals(MeshListenerMode.REFUSING, listeners.first().mode)
    assertTrue(dialer.dials.none { it.forwarded })
  }

  @Test fun everyForegroundRebindKeepsThePortWhileNothingElseTakesIt() {
    val transport = track(MeshTransport(FakeDialer()) {})
    val port = transport.bind(MACHINE_A).port
    // Each rebind closes the listener while its accept thread is blocked, then binds again at
    // once: the port is let go before the bind, so it never moves.
    repeat(50) {
      transport.enterBackground()
      val (_, listeners) =
        transport.enterForeground(rebind = true, requestedAt = transport.currentEpoch)!!
      assertEquals(port, listeners.first().port)
      assertNull(listeners.first().previousPort)
    }
  }

  @Test fun aCancelledListenersPortIsFreeOnceCancelReturns() {
    val transport = track(MeshTransport(FakeDialer()) {})
    val port = transport.bind(MACHINE_A).port
    repeat(50) {
      transport.listenerForTests(MACHINE_A)!!.cancel()
      // At once: cancel returned only once the accept thread let the port go.
      takePortOnce(port).close()
      assertEquals(port, transport.listenerForTests(MACHINE_A)!!.restore())
    }
  }

  @Test fun restoreWaitsBrieflyForItsPortRatherThanMoving() {
    val transport = track(MeshTransport(FakeDialer()) {})
    val port = transport.bind(MACHINE_A).port
    val listener = transport.listenerForTests(MACHINE_A)!!
    listener.cancel()
    // The port is still held when restore first asks, as an old socket not let go yet is; it is
    // let go after that first miss.
    val holding = takePort(port)
    var misses = 0
    listener.afterSamePortMissForTests = {
      misses += 1
      holding.close()
    }
    try {
      assertEquals(port, listener.restore())
      assertEquals(1, misses)
    } finally {
      listener.afterSamePortMissForTests = null
      holding.close()
    }
  }

  @Test fun rebindKeepsThePortOrReportsTheMove() {
    val transport = track(MeshTransport(FakeDialer()) {})
    val port = transport.bind(MACHINE_A).port
    transport.enterBackground()
    val (_, same) = transport.enterForeground(rebind = true, requestedAt = transport.currentEpoch)!!
    assertEquals(port, same.first().port)
    assertNull(same.first().previousPort)
    // Something else takes the port in the moment the listener is closed.
    transport.listenerForTests(MACHINE_A)!!.cancel()
    takePort(port).use {
      transport.enterBackground()
      val (_, moved) = transport.enterForeground(
        rebind = true,
        requestedAt = transport.currentEpoch
      )!!
      assertNotEquals(port, moved.first().port)
      assertEquals(port, moved.first().previousPort)
    }
  }

  @Test fun aMoveAForegroundCouldNotReportIsReportedByTheNext() {
    val transport = track(MeshTransport(FakeDialer()) {})
    val port = transport.bind(MACHINE_A).port
    transport.enterBackground()
    transport.listenerForTests(MACHINE_A)!!.cancel()
    takePort(port).use {
      // A background comes while the listener is being moved: that foreground does not commit.
      transport.afterRebindForTests = { transport.enterBackground() }
      assertNull(transport.enterForeground(rebind = true, requestedAt = transport.currentEpoch))
      transport.afterRebindForTests = null
    }
    val (_, listeners) = transport.enterForeground(
      rebind = true,
      requestedAt = transport.currentEpoch
    )!!
    assertNotEquals(port, listeners.first().port)
    assertEquals(
      "the next foreground reports the port JavaScript knows",
      port,
      listeners.first().previousPort
    )
    transport.enterBackground()
    val (_, after) = transport.enterForeground(
      rebind = true,
      requestedAt = transport.currentEpoch
    )!!
    assertNull("a move is reported once", after.first().previousPort)
  }

  @Test fun aListenerMovedTwiceBeforeAForegroundCommitsReportsItsFirstPort() {
    val transport = track(MeshTransport(FakeDialer()) {})
    val port = transport.bind(MACHINE_A).port
    // Each port it leaves stays taken through the end: none can come back to it.
    val held = ArrayList<java.net.ServerSocket>()
    try {
      repeat(2) {
        transport.enterBackground()
        // Whatever port it is on now is taken as it is closed, and a background comes meanwhile.
        val current = transport.listenerForTests(MACHINE_A)!!.lastBoundPort
        transport.listenerForTests(MACHINE_A)!!.cancel()
        held += takePort(current)
        transport.afterRebindForTests = { transport.enterBackground() }
        assertNull(transport.enterForeground(rebind = true, requestedAt = transport.currentEpoch))
      }
      transport.afterRebindForTests = null
      val (_, listeners) = transport.enterForeground(
        rebind = true,
        requestedAt = transport.currentEpoch
      )!!
      assertNotEquals(port, listeners.first().port)
      assertEquals("the port JavaScript knows, not the one between", port, listeners.first().previousPort)
    } finally {
      transport.afterRebindForTests = null
      held.forEach { it.close() }
    }
  }

  @Test fun aBindAfterAnUnreportedMoveClearsIt() {
    val transport = track(MeshTransport(FakeDialer()) {})
    val port = transport.bind(MACHINE_A).port
    transport.enterBackground()
    transport.listenerForTests(MACHINE_A)!!.cancel()
    takePort(port).use {
      transport.afterRebindForTests = { transport.enterBackground() }
      assertNull(transport.enterForeground(rebind = true, requestedAt = transport.currentEpoch))
      transport.afterRebindForTests = null
    }
    // The follower binds meanwhile, and so reads where the listener is now.
    val now = transport.bind(MACHINE_A).port
    assertNotEquals(port, now)
    val (_, listeners) = transport.enterForeground(
      rebind = true,
      requestedAt = transport.currentEpoch
    )!!
    assertNull("a move already read is not reported again", listeners.first().previousPort)
  }

  @Test fun anInterruptedRebindLeavesItsListenerUnboundRatherThanMovingIt() {
    val transport = track(MeshTransport(FakeDialer()) {})
    val portA = transport.bind(MACHINE_A).port
    val portB = transport.bind(MACHINE_B).port
    transport.enterBackground()
    val listenerA = transport.listenerForTests(MACHINE_A)!!
    listenerA.cancel()
    // A's port is taken while it is rebound, and the rebinding thread is interrupted meanwhile.
    val holding = takePort(portA)
    listenerA.afterSamePortMissForTests = { Thread.currentThread().interrupt() }
    try {
      transport.enterForeground(rebind = true, requestedAt = transport.currentEpoch)
    } finally {
      listenerA.afterSamePortMissForTests = null
      Thread.interrupted()
      holding.close()
    }
    // A stayed unbound rather than taking a new port; B, rebound before or not at all, kept its own.
    assertEquals(0, listenerA.port)
    assertEquals(portB, transport.listenerForTests(MACHINE_B)!!.port)
    // Asked again, A is back on its port.
    assertEquals(portA, transport.bind(MACHINE_A).port)
  }

  @Test fun aCancelledListenerReadsUnbound() {
    val listener = MeshListener(MACHINE_A) { it.close() }
    val port = listener.bind(0)
    listener.cancel()
    assertEquals(0, listener.port)
    assertEquals(port, listener.lastBoundPort)
  }
}
