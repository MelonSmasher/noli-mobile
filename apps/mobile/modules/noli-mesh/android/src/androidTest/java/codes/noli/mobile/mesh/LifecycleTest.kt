package codes.noli.mobile.mesh

import android.content.Context
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.Collections
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The runtime's process lifecycle on a real [LifecycleRegistry], as
 * ProcessLifecycleOwner drives it: stop and start reach the transport in
 * order, a stop before the observer existed is caught up, and JavaScript
 * hears each transition.
 */
@RunWith(AndroidJUnit4::class)
class LifecycleTest {
  private val context: Context = ApplicationProvider.getApplicationContext()
  private val testId = UUID.randomUUID().toString()
  private val stateDir = File(context.noBackupFilesDir, "mesh-lifecycle-$testId")
  private val keystore = KeystoreKeyProtector("noli-mesh-wrap-lifecycle-$testId.")
  private val runtimes = ArrayList<NoliMeshRuntime>()

  private class Owner : LifecycleOwner {
    val registry = LifecycleRegistry.createUnsafe(this)
    override val lifecycle: Lifecycle get() = registry
  }

  private fun onMain(block: () -> Unit) {
    InstrumentationRegistry.getInstrumentation().runOnMainSync(block)
  }

  private fun idle() = InstrumentationRegistry.getInstrumentation().waitForIdleSync()

  private fun runtime(owner: Owner): NoliMeshRuntime =
    NoliMeshRuntime(context, stateDir, keystore, owner.lifecycle).also {
      runtimes += it
      idle()
    }

  @After
  fun tearDown() {
    runtimes.forEach { it.close() }
    keystore.prune("")
    stateDir.deleteRecursively()
  }

  private fun awaitCondition(
    what: String,
    condition: () -> Boolean
  ) {
    val deadline = System.nanoTime() + 5_000_000_000L
    while (!condition()) {
      if (System.nanoTime() > deadline) throw AssertionError("timed out: $what")
      Thread.sleep(20)
    }
  }

  @Test
  fun stopAndStartReachTheTransportInOrder() {
    val owner = Owner()
    onMain { owner.registry.currentState = Lifecycle.State.RESUMED }
    val runtime = runtime(owner)
    val view = runtime.attach()
    val phases = Collections.synchronizedList(ArrayList<String>())
    view.onLifecycle { phases += it.phase }
    assertTrue(runtime.transport.isForeground)

    onMain { owner.registry.currentState = Lifecycle.State.CREATED }
    // Synchronously, on the main thread.
    assertFalse(runtime.transport.isForeground)
    assertEquals(listOf("background"), phases.toList())

    onMain { owner.registry.currentState = Lifecycle.State.RESUMED }
    awaitCondition("foreground") { runtime.transport.isForeground }
    awaitCondition("the foreground event") { phases.size == 2 }
    assertEquals(listOf("background", "foreground"), phases.toList())
    view.destroy()
  }

  @Test
  fun aStopBeforeTheObserverExistedIsCaughtUp() {
    val owner = Owner()
    onMain { owner.registry.currentState = Lifecycle.State.RESUMED }
    // The runtime reads "started", then the app stops before its observer is added:
    // both in one main-thread turn, so the observer the constructor posts is added
    // only after the stop, and is brought up to CREATED without any onStop.
    var created: NoliMeshRuntime? = null
    onMain {
      created =
        NoliMeshRuntime(context, stateDir, keystore, owner.lifecycle).also { runtimes += it }
      assertTrue("constructed in the foreground", created!!.transport.isForeground)
      owner.registry.currentState = Lifecycle.State.CREATED
    }
    val runtime = created!!
    idle()
    awaitCondition("the transport went to the background") { !runtime.transport.isForeground }
  }

  @Test
  fun aForegroundQueuedBehindTheWorkerNeverReopensTheTransport() {
    val owner = Owner()
    onMain { owner.registry.currentState = Lifecycle.State.RESUMED }
    val runtime = runtime(owner)
    val view = runtime.attach()
    val phases = Collections.synchronizedList(ArrayList<String>())
    view.onLifecycle { phases += it.phase }
    // The worker is held, so every transition below queues behind it.
    val holding = CountDownLatch(1)
    val held = CountDownLatch(1)
    assertTrue(
      runtime.onWorkerForTests {
        holding.countDown()
        held.await(10, TimeUnit.SECONDS)
      }
    )
    assertTrue(holding.await(5, TimeUnit.SECONDS))
    // Stop, start and stop again on the main thread while the worker is busy: the start's
    // foreground, queued behind it, must not commit after the second stop.
    onMain {
      owner.registry.currentState = Lifecycle.State.CREATED
      owner.registry.currentState = Lifecycle.State.RESUMED
      owner.registry.currentState = Lifecycle.State.CREATED
    }
    held.countDown()
    // Everything queued so far has run once this does.
    val drained = CountDownLatch(1)
    assertTrue(runtime.onWorkerForTests { drained.countDown() })
    assertTrue(drained.await(10, TimeUnit.SECONDS))
    assertFalse(runtime.transport.isForeground)
    assertEquals("no foreground was announced", listOf("background", "background"), phases.toList())
    view.destroy()
  }
}
