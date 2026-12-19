package codes.noli.mobile.mesh

import android.content.Context
import android.os.ParcelFileDescriptor
import android.util.Log
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.SecretKey

/**
 * Drives the runtime owner on the real Mesh Core library through the calls
 * the `NoliMesh` module makes, each test with a private
 * state directory and Keystore namespace. Needs network access to reach the
 * tailnet's control server (`needs_login`).
 */
@RunWith(AndroidJUnit4::class)
class NoliMeshRuntimeTest {
  private val context: Context = ApplicationProvider.getApplicationContext()
  private val testId = UUID.randomUUID().toString()
  private val stateDir = File(context.noBackupFilesDir, "mesh-test-$testId")
  private val keystore = KeystoreKeyProtector("noli-mesh-wrap-test-$testId.")
  private val spy = SpyProtector(keystore)
  private lateinit var runtime: NoliMeshRuntime

  @Before
  fun setUp() {
    runtime = NoliMeshRuntime(context, stateDir, spy, lifecycle = null)
  }

  @After
  fun tearDown() {
    runtime.close()
    keystore.prune("")
    stateDir.deleteRecursively()
  }

  @Test
  fun keysNeverReachTheJavaScriptFacingApi() {
    val view = runtime.attach()
    val returned = mutableListOf<Any?>()

    val info = view.call { start(it) }.asMap().also { returned += it }
    assertEquals(true, info["opened"])
    var snapshot = view.call { nextStatus("0", it) }.asMap().also { returned += it }
    returned += view.call { enable(it) }
    // An unenrolled node reaches needs_login with an auth URL from the control server.
    snapshot =
      awaitStatus(view, snapshot, returned) {
        it.getString("state") == "needs_login" &&
          authUrl(it) != null
      }
    assertTrue(authUrl(JSONObject(snapshot["json"] as String))!!.startsWith("https://"))
    returned += view.call { diagnostics(it) }
    returned.addAll(machineValues(view))

    assertTrue("the core wrapped a data key", spy.dataKeys.isNotEmpty())
    assertTrue("the core stored a wrapped key", spy.wrappedKeys.isNotEmpty())
    val text = returned.joinToString("\n") { flatten(it) }
    val secrets = spy.dataKeys + spy.wrappedKeys
    for (secret in secrets) {
      for (form in encodings(secret)) {
        assertFalse("a key in the form \"$form\" reached JavaScript", text.contains(form))
      }
    }
    for (generation in spy.generations) {
      assertFalse(
        "a key generation reached JavaScript",
        text.contains(generation, ignoreCase = true)
      )
    }

    // The platform key never leaves the Keystore.
    val androidKeystore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    assertTrue(spy.generations.isNotEmpty())
    for (generation in spy.generations) {
      val key = androidKeystore.getKey(keystore.aliasFor(generation), null) as SecretKey
      assertNull("the Keystore key is exportable", key.encoded)
    }
  }

  @Test
  fun reloadReusesTheNodeAndCancelsTheOldWaiters() {
    val first = runtime.attach()
    val started = first.call { start(it) }.asMap()
    assertEquals(true, started["opened"])
    assertEquals(1, started["opens"])
    val snapshot = first.call { nextStatus("0", it) }.asMap()
    val instanceId = instanceId(snapshot)

    // A parked waiter on the module instance that a reload destroys. The
    // node is not enabled, so its status does not change meanwhile.
    val parked = BlockingReply()
    first.nextStatus(snapshot["seq"] as String, parked)
    assertEquals(1, first.call { diagnostics(it) }.asMap()["waiters"])
    assertFalse(parked.isDone())
    first.destroy()
    assertEquals(NoliMeshRuntime.CANCELLED, parked.rejectionCode())
    assertEquals(
      NoliMeshRuntime.CANCELLED,
      BlockingReply().also {
        first.nextStatus("0", it)
      }.rejectionCode()
    )

    val second = runtime.attach()
    val restarted = second.call { start(it) }.asMap()
    assertEquals(false, restarted["opened"])
    assertEquals(1, restarted["opens"])
    assertEquals(instanceId, instanceId(second.call { nextStatus("0", it) }.asMap()))

    // The process's one node: a second open elsewhere is refused.
    val otherDir = File(context.noBackupFilesDir, "mesh-test-$testId-other")
    val otherKeys = KeystoreKeyProtector("noli-mesh-wrap-test-$testId-other.")
    try {
      val handle =
        NoliMeshNative.open(
          otherDir.absolutePath.toByteArray(),
          "second".toByteArray(),
          ProtectorBridge(otherKeys),
        )
      NoliMeshNative.close(handle)
      fail("a second noli_mesh_open in the process succeeded")
    } catch (error: NoliMeshException) {
      assertEquals(NoliMeshException.BUSY, error.status)
      assertEquals("busy", error.code)
    } finally {
      otherKeys.prune("")
      otherDir.deleteRecursively()
    }

    val diagnostics = second.call { diagnostics(it) }.asMap()
    assertEquals(1, diagnostics["opens"])
    assertEquals(true, diagnostics["open"])
    assertEquals(0, diagnostics["waiters"])
    assertEquals(2, diagnostics["moduleInstances"])
  }

  @Test
  fun networkIsReportedBeforeEnable() {
    val view = runtime.attach()
    assertEquals(
      "not_started",
      BlockingReply().also { view.enable(it) }.rejectionCode(),
    )
    view.call { start(it) }
    val diagnostics = view.call { diagnostics(it) }.asMap()
    val explain = "${diagnostics["lastNetworkError"]} for ${NetworkReporter.describe(null)}"
    assertNull(explain, diagnostics["lastNetworkError"])
    assertTrue(
      "networkReports = ${diagnostics["networkReports"]}",
      (diagnostics["networkReports"] as Int) >= 1
    )
    // Mesh Core refuses enable with `state` until the network was reported.
    assertNull(view.call { enable(it) })

    // The report names only interfaces that exist.
    val report = JSONObject(NetworkReporter.describe(null))
    assertEquals("", report.getString("default_interface"))
    assertEquals("", report.getString("gateway"))
    val names =
      (0 until report.getJSONArray("interfaces").length()).map {
        report.getJSONArray("interfaces").getJSONObject(it).getString("name")
      }
    assertTrue("loopback is enumerated: $names", "lo" in names)
  }

  /** Each live view hears device network changes; a destroyed one never again. */
  @Test
  fun networkChangesReachLiveViewsOnly() {
    val first = runtime.attach()
    val second = runtime.attach()
    val heard = ConcurrentHashMap<String, Int>()
    first.onNetworkChanged { heard.merge("first", 1, Int::plus) }
    second.onNetworkChanged { heard.merge("second", 1, Int::plus) }
    first.call { start(it) }
    // Registering the default-network callback reports the current network at once.
    awaitCondition("both views heard the network: $heard") {
      (heard["first"] ?: 0) >= 1 && (heard["second"] ?: 0) >= 1
    }
    second.destroy()
    val secondBefore = heard["second"]
    val firstBefore = heard.getValue("first")
    // Airplane mode drops the default network: the reporter's callback runs again.
    shell("cmd connectivity airplane-mode enable")
    try {
      awaitCondition("the live view heard airplane mode: $heard") {
        heard.getValue("first") >
          firstBefore
      }
    } finally {
      shell("cmd connectivity airplane-mode disable")
    }
    Log.i("NoliMeshRuntimeTest", "networkChanged heard: $heard")
    assertEquals(secondBefore, heard["second"])
  }

  @Test
  fun parkedWaitersAreBounded() {
    val view = runtime.attach()
    view.call { start(it) }
    val seq = view.call { nextStatus("0", it) }.asMap()["seq"] as String
    val parked =
      List(NoliMeshRuntime.MAX_WAITERS) {
        BlockingReply().also { reply -> view.nextStatus(seq, reply) }
      }
    assertEquals(
      NoliMeshRuntime.TOO_MANY_WAITERS,
      BlockingReply().also { view.nextStatus(seq, it) }.rejectionCode(),
    )
    assertEquals(
      "invalid_argument",
      BlockingReply().also {
        view.nextStatus("-1", it)
      }.rejectionCode()
    )
    view.destroy()
    parked.forEach { assertEquals(NoliMeshRuntime.CANCELLED, it.rejectionCode()) }
  }

  @Test
  fun forgettingAnUnpairedServerIsNotPaired() {
    val view = runtime.attach()
    view.call { start(it) }
    val forgotten = BlockingReply().also { view.node.forget(randomInstanceId(), it) }
    assertEquals("not_paired", forgotten.rejectionCode())
    // Not one of our ids (uppercase hex): refused before Mesh Core ever sees it.
    val upper = BlockingReply().also { view.node.forget("A".repeat(64), it) }
    assertEquals("invalid_argument", upper.rejectionCode())
  }

  @Test
  fun resetReplacesTheIdentityAndAcknowledgingIsIdempotent() {
    val view = runtime.attach()
    view.call { start(it) }
    val before = view.call { nextStatus("0", it) }.asMap()
    // Nothing to acknowledge on a node that was never reset.
    assertNull(view.call { node.acknowledgeStateReset(it) })
    assertNull(view.call { node.reset(it) })
    // Read now, the status already carries the new identity: callers decide from it.
    val now = JSONObject(view.call { node.status(it) } as String)
    assertNotEquals(instanceId(before), now.getString("instance_id"))
    val after = awaitStatus(view, before, mutableListOf()) {
      it.getString("instance_id") !=
        instanceId(before)
    }
    val status = JSONObject(after["json"] as String)
    assertEquals(0, status.getJSONArray("servers").length())
    assertEquals(0, status.getJSONArray("pairings").length())
  }

  @Test
  fun discardIsRefusedWhileTheNodeIsOpenAndClearsStateOtherwise() {
    val view = runtime.attach()
    view.call { start(it) }
    val opened = instanceId(view.call { nextStatus("0", it) }.asMap())
    assertEquals(
      "busy",
      BlockingReply().also {
        view.node.discardProtectedState(it)
      }.rejectionCode()
    )
    runtime.close()

    // A new owner on the same directory and namespace, as after a failed open.
    runtime = NoliMeshRuntime(context, stateDir, spy, lifecycle = null)
    val fresh = runtime.attach()
    assertNull(fresh.call { node.discardProtectedState(it) })
    fresh.call { start(it) }
    assertNotEquals(opened, instanceId(fresh.call { nextStatus("0", it) }.asMap()))
  }

  /** Follows the status stream from [from] until [reached] holds, recording every returned value. */
  private fun awaitStatus(
    view: NoliMeshRuntime.View,
    from: Map<String, Any?>,
    returned: MutableList<Any?>,
    reached: (JSONObject) -> Boolean
  ): Map<String, Any?> {
    var snapshot = from
    val deadline = System.nanoTime() + STATE_TIMEOUT_NANOS
    while (true) {
      val status = JSONObject(snapshot["json"] as String)
      Log.i(
        TAG,
        "status seq ${snapshot["seq"]}: ${status.getString(
          "state"
        )}, auth URL: ${authUrl(status) != null}",
      )
      if (reached(status)) break
      val remaining = (deadline - System.nanoTime()) / NANOS_PER_SECOND
      if (remaining <=
        0
      ) {
        fail("status never reached the expected state; last: ${status.getString("state")}")
      }
      val next = BlockingReply()
      view.nextStatus(snapshot["seq"] as String, next)
      snapshot = next.value(remaining).asMap().also { returned += it }
    }
    return snapshot
  }

  /** Runs `command` as the shell user and waits for it to finish. */
  private fun shell(command: String) {
    InstrumentationRegistry
      .getInstrumentation()
      .uiAutomation
      .executeShellCommand(command)
      .let { ParcelFileDescriptor.AutoCloseInputStream(it) }
      .use { it.readBytes() }
  }

  /**
   * What the client-facing functions return: the machines, the next
   * snapshot after a server was fed, a refused call and stream, and the
   * diagnostics.
   */
  private fun awaitCondition(
    what: String,
    condition: () -> Boolean
  ) {
    val deadline = System.nanoTime() + CONDITION_TIMEOUT_NS
    while (!condition()) {
      if (System.nanoTime() > deadline) fail("timed out: $what")
      Thread.sleep(POLL_MS)
    }
  }

  /**
   * What the machine functions return: a bound listener, a refused switch
   * to forwarding, an exchange's failure, the listeners and the diagnostics.
   */
  private fun machineValues(view: NoliMeshRuntime.View): List<Any?> {
    val values = mutableListOf<Any?>()
    val machine = randomInstanceId()
    values += view.call { machines.bindListener(machine, it) }
    values += BlockingReply().also { view.machines.setForwarding(machine, true, it) }.rejected()
    values +=
      BlockingReply().also {
        view.machines.exchange(machine, "GET", DESCRIPTOR, null, it)
      }.rejected()
    values += view.call { machines.listeners(it) }
    values += view.call { machines.lifecycle(it) }
    values += view.call { diagnostics(it) }
    return values
  }

  /** A listener on the node refuses until a grant, and exchanges are confined to the allowlist. */
  @Test
  fun aListenerOnTheNodeRefusesUntilAGrant() {
    val view = runtime.attach()
    val started = view.call { start(it) }.asMap()
    val machine = randomInstanceId()
    val listener = view.call { machines.bindListener(machine, it) }.asMap()
    assertEquals("refusing", listener["mode"])
    val port = listener["port"] as Int
    assertEquals(port, view.call { machines.bindListener(machine, it) }.asMap()["port"])
    val refusal = BlockingReply().also {
      view.machines.setForwarding(machine, true, it)
    }.rejectionCode()
    assertEquals(if (started["forwardedDial"] == true) "no_guard" else "unsupported", refusal)
    assertEquals(NoliMeshNative.headerAbiVersion() >= 2, started["forwardedDial"])
    // A connection to a refusing listener is closed at once.
    java.net.Socket("127.0.0.1", port).use { socket ->
      socket.soTimeout = 5_000
      assertEquals(-1, socket.getInputStream().read())
    }
    val refused = BlockingReply().also {
      view.machines.exchange(machine, "GET", "/api/orchestration", null, it)
    }
    assertEquals("not_allowed", refused.rejectionCode())
    val unpaired = BlockingReply().also {
      view.machines.exchange(machine, "POST", "/api/mesh/session", "{}", it)
    }
    assertTrue(unpaired.rejectionCode() in setOf("state", "not_paired", "unavailable"))
  }

  private fun randomInstanceId(): String =
    ByteArray(INSTANCE_ID_BYTES).also {
      SecureRandom().nextBytes(it)
    }.joinToString("") { "%02x".format(it) }

  private fun authUrl(status: JSONObject): String? =
    if (status.isNull("auth_url")) null else status.getString("auth_url")

  private fun instanceId(snapshot: Map<String, Any?>): String =
    JSONObject(snapshot["json"] as String).getString("instance_id")

  private fun flatten(value: Any?): String =
    when (value) {
      is Map<*, *> -> value.entries.joinToString("\n") { "${it.key}=${flatten(it.value)}" }
      else -> value.toString()
    }

  private fun encodings(secret: ByteArray): List<String> {
    val hex = secret.joinToString("") { "%02x".format(it) }
    return listOf(
      hex,
      hex.uppercase(),
      Base64.getEncoder().encodeToString(secret),
      Base64.getEncoder().withoutPadding().encodeToString(secret),
      Base64.getUrlEncoder().withoutPadding().encodeToString(secret),
      String(secret, Charsets.ISO_8859_1),
    )
  }

  private companion object {
    const val TAG = "NoliMeshRuntimeTest"
    const val NANOS_PER_SECOND = 1_000_000_000L
    const val STATE_TIMEOUT_NANOS = 120 * NANOS_PER_SECOND
    const val POLL_MS = 50L
    const val CONDITION_TIMEOUT_NS = 5 * NANOS_PER_SECOND
    const val INSTANCE_ID_BYTES = 32
    const val DESCRIPTOR = "/.well-known/noli/environment"
  }
}
