package codes.noli.mobile.mesh

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import codes.noli.mobile.mesh.transport.MeshDialer
import codes.noli.mobile.mesh.transport.MeshEpochGate
import codes.noli.mobile.mesh.transport.MeshExchangeRequest
import codes.noli.mobile.mesh.transport.MeshExchangeResponse
import codes.noli.mobile.mesh.transport.MeshFailure
import codes.noli.mobile.mesh.transport.MeshInstance
import codes.noli.mobile.mesh.transport.MeshListenerInfo
import codes.noli.mobile.mesh.transport.MeshListenerMode
import codes.noli.mobile.mesh.transport.MeshMachineEvent
import codes.noli.mobile.mesh.transport.MeshStream
import codes.noli.mobile.mesh.transport.MeshTransport
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Receives one result of a JavaScript-facing call: the value JavaScript gets, or a coded rejection. */
interface Reply {
  fun resolve(value: Any?)

  fun reject(
    code: String,
    message: String
  )
}

/**
 * The process's one Mesh Core node and everything that must outlive a
 * JavaScript runtime: the handle, the key protector (kept until close), the
 * status thread, the network reporter, the lifecycle observer, the parked
 * `nextStatus` waiters and the loopback transport (one listener per paired
 * machine) that dials through the node. Module instances are [View]s onto
 * it; a JavaScript reload creates a new view, never a second node, and
 * nothing here closes the node or a listener when a view goes away.
 *
 * Threads: lifecycle and control calls run on one worker thread, so
 * concurrent first `start` calls open once and lifecycle transitions
 * serialize with commands. The status wait has its own thread. Waits,
 * exchanges and dials run per machine on the transport's lane threads, so
 * a slow machine never holds up another one or a background suspend. The
 * product owner is [shared] (fixed state directory, Keystore protector,
 * process lifecycle); tests construct their own and [close] it.
 */
class NoliMeshRuntime internal constructor(
  context: Context,
  private val stateDir: File,
  private val protector: KeyProtector,
  private val lifecycle: Lifecycle?
) {
  private val appContext = context.applicationContext
  private val worker: ExecutorService =
    Executors.newSingleThreadExecutor { task -> Thread(task, "noli-mesh-worker") }
  private val lock = Any()

  // Guarded by lock.
  private var handle = 0L
  private var opens = 0
  private var latest: NativeStatus? = null
  private val waiters = ArrayList<Waiter>()
  private var moduleInstances = 0
  private var liveModules = 0
  private var networkReports = 0
  private var lastNetworkError: String? = null
  private var statusThread: Thread? = null
  private var networkReporter: NetworkReporter? = null

  /** Each live view's listeners. Guarded by lock. */
  private val networkListeners = HashMap<View, () -> Unit>()
  private val machineListeners = HashMap<View, (MeshMachineEvent) -> Unit>()
  private val lifecycleListeners = HashMap<View, (LifecycleEvent) -> Unit>()

  /** Lifecycle announcements go out in epoch order. */
  private val lifecycleGate = MeshEpochGate()

  // Kept from open until close: the core holds a reference through the JNI shim.
  private var bridge: ProtectorBridge? = null

  /** The node as the transport's dialer; the transport holds it weakly, so this field keeps it. */
  private val dialer =
    object : MeshDialer {
      override fun dial(
        instanceId: String,
        forwarded: Boolean
      ): MeshStream {
        val (current, generation) = node()
        val fd =
          meshFailure {
            forgettingLost(current, generation) {
              if (forwarded) {
                NoliMeshNative.dialForwarded(current, instanceId.utf8())
              } else {
                NoliMeshNative.dial(current, instanceId.utf8())
              }
            }
          }
        return FdMeshStream(fd)
      }

      override fun waitReady(
        instanceId: String,
        timeoutMs: Int
      ) {
        val (current, generation) = node()
        meshFailure {
          forgettingLost(current, generation) {
            NoliMeshNative.waitReady(
              current,
              instanceId.utf8(),
              timeoutMs.coerceIn(0, MAX_WAIT_MS)
            )
          }
        }
      }

      override val forwardedDialAvailable: Boolean get() = NoliMeshNative.forwardedDialAvailable()
    }

  /** Every paired machine's loopback listener. */
  val transport = MeshTransport(dialer) { event -> announceMachine(event) }

  /** What the app's lifecycle did to the transport, for JavaScript (`lifecycle` events). */
  class LifecycleEvent(
    val phase: String,
    val epoch: Long,
    val listeners: List<MeshListenerInfo>
  )

  private val lifecycleState =
    AtomicReference(
      if (lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) !=
        false
      ) {
        FOREGROUND
      } else {
        BACKGROUND
      },
    )

  private val lifecycleObserver =
    object : DefaultLifecycleObserver {
      override fun onStart(owner: LifecycleOwner) {
        lifecycleState.set(FOREGROUND)
        // Read here, on the main thread: a background before the worker gets
        // to this transition makes the transport refuse to commit it.
        val requestedAt = transport.currentEpoch
        submit { foregroundOnWorker(requestedAt) }
      }

      override fun onStop(owner: LifecycleOwner) = enterBackground()
    }

  /**
   * Main thread, synchronously: every listener refuses and its connections
   * close before anything else runs; then the node suspends on the worker.
   */
  private fun enterBackground() {
    val (epoch, listeners) = transport.enterBackground()
    announceLifecycle(LifecycleEvent(BACKGROUND, epoch, listeners))
    lifecycleState.set(SUSPENDING)
    submit { suspendNode() }
  }

  init {
    if (lifecycleState.get() != FOREGROUND) transport.enterBackground()
    lifecycle?.let { observed ->
      mainHandler.post {
        observed.addObserver(lifecycleObserver)
        // A new observer is brought up to the current state, never down: an app
        // that stopped after this runtime read its state, before the observer
        // existed, gets no onStop. Catch that up here.
        if (!observed.currentState.isAtLeast(Lifecycle.State.STARTED) &&
          lifecycleState.get() == FOREGROUND
        ) {
          enterBackground()
        }
      }
    }
  }

  private class Waiter(
    val view: View,
    val afterSeq: ULong,
    val reply: Reply
  )

  /** A module instance's view of the runtime (one per JavaScript runtime). */
  fun attach(): View {
    val number =
      synchronized(lock) {
        moduleInstances += 1
        liveModules += 1
        moduleInstances
      }
    return View(number)
  }

  inner class View internal constructor(
    @Suppress("unused") private val number: Int
  ) {
    // Guarded by the runtime's lock.
    private var destroyed = false

    /** Mesh Core's outgoing pairing (`discover`, `pair_start`, `pair_confirm`, `pair_cancel`). */
    val pairing = Pairing()

    /** The node's lifecycle beyond on and off (`forget`, `reset`, state-reset acknowledgement, discard). */
    val node = Node()

    /** The loopback listeners, readiness waits and exchanges. */
    val machines = Machines()

    /** Opens the node once per process: `{abiVersion, opens, opened, forwardedDial}`. */
    fun start(reply: Reply) = command(reply) { startNode() }

    fun enable(reply: Reply) =
      command(reply) {
        NoliMeshNative.enable(requireHandle())
        null
      }

    fun login(reply: Reply) =
      command(reply) {
        NoliMeshNative.login(requireHandle())
        null
      }

    /**
     * Every machine's grant lapses from before the disconnect is queued until
     * after it ran: after the node comes back, each machine needs a fresh
     * session before it forwards again.
     */
    fun disconnect(reply: Reply) {
      if (isDestroyed()) return reply.reject(CANCELLED, "the module was destroyed")
      transport.fence(null)
      command(reply, after = { transport.unfence(null) }) {
        NoliMeshNative.disconnect(requireHandle())
        null
      }
    }

    /**
     * Resolves `{seq, json}` with the first snapshot newer than [afterSeq]
     * (a decimal u64; "0" for the current one), parking until the status
     * thread publishes one.
     */
    fun nextStatus(
      afterSeq: String,
      reply: Reply
    ) {
      // Canonical only, as on iOS: no sign, no leading zeros.
      val after = afterSeq.toULongOrNull()?.takeIf { it.toString() == afterSeq }
      var refusal: MeshFailure? = null
      val ready: NativeStatus? =
        synchronized(lock) {
          val current = latest
          refusal =
            when {
              after == null -> MeshFailure(
                "invalid_argument",
                "afterSeq must be a decimal u64"
              )
              destroyed -> MeshFailure.cancelled()
              handle == 0L -> MeshFailure.notStarted()
              current != null && current.seq.toULong() > after -> null
              waiters.size >= MAX_WAITERS -> MeshFailure(
                TOO_MANY_WAITERS,
                "too many pending status requests"
              )
              else -> {
                waiters += Waiter(this, after, reply)
                return
              }
            }
          current.takeIf { refusal == null }
        }
      refusal?.let { reply.reject(it.code, it.message.orEmpty()) }
      ready?.let { reply.resolve(snapshotValue(it)) }
    }

    fun diagnostics(reply: Reply) = reply.resolve(diagnosticsValue())

    /**
     * The module instance went away (JavaScript reload): its parked
     * waiters are cancelled and its listeners go. Listeners and their
     * modes stay: they belong to the process.
     */
    fun destroy() {
      val cancelled =
        synchronized(lock) {
          if (!destroyed) liveModules -= 1
          destroyed = true
          networkListeners.remove(this)
          machineListeners.remove(this)
          lifecycleListeners.remove(this)
          waiters.filter { it.view === this }.also { waiters.removeAll(it.toSet()) }
        }
      cancelled.forEach { it.reply.reject(CANCELLED, "the module was destroyed") }
    }

    /**
     * Calls [listener] on the worker after each device network change has
     * been reported to the node, until this view is destroyed.
     */
    fun onNetworkChanged(listener: () -> Unit) {
      synchronized(lock) { if (!destroyed) networkListeners[this] = listener }
    }

    /** A listener stopped forwarding on its own (`denied`, `guard_lost`). */
    fun onMachineChanged(listener: (MeshMachineEvent) -> Unit) {
      synchronized(lock) { if (!destroyed) machineListeners[this] = listener }
    }

    /** The app went to the background, or came back with its listeners ready. */
    fun onLifecycle(listener: (LifecycleEvent) -> Unit) {
      synchronized(lock) { if (!destroyed) lifecycleListeners[this] = listener }
    }

    /** A view whose JavaScript runtime went away changes nothing: not even the shared transport. */
    private fun isDestroyed(): Boolean = synchronized(lock) { destroyed }

    /** Runs [body] on the worker; [after] runs once it ran or was refused, before the reply. */
    private fun command(
      reply: Reply,
      after: () -> Unit = {},
      body: () -> Any?
    ) {
      if (isDestroyed()) {
        after()
        return reply.reject(CANCELLED, "the module was destroyed")
      }
      val submitted =
        submit {
          deliver(reply) {
            // A command that finds the handle lost forgets it at once, as the status thread would
            // when it catches up: the next start opens a fresh node rather than answer on this one.
            val (atStart, generation) = synchronized(lock) { handle to opens }
            try {
              if (atStart == 0L) body() else forgettingLost(atStart, generation, body)
            } finally {
              after()
            }
          }
        }
      if (!submitted) {
        after()
        reply.reject(CANCELLED, "the mesh runtime is closed")
      }
    }

    /** Mesh Core's outgoing pairing; each call runs on the worker like every other command. */
    inner class Pairing internal constructor() {
      /** Looks for Noli servers on the tailnet; results appear in status `peers`. */
      fun discover(reply: Reply) =
        command(reply) {
          NoliMeshNative.discover(requireHandle())
          null
        }

      /** Starts pairing with a discovered peer; resolves the pairing JSON. */
      fun start(
        peerId: String,
        reply: Reply
      ) = command(reply) {
        NoliMeshNative.pairStart(requireHandle(), peerId.utf8()).toString(Charsets.UTF_8)
      }

      fun confirm(
        requestId: String,
        reply: Reply
      ) = command(reply) {
        NoliMeshNative.pairConfirm(requireHandle(), requestId.utf8())
        null
      }

      fun cancel(
        requestId: String,
        reply: Reply
      ) = command(reply) {
        NoliMeshNative.pairCancel(requireHandle(), requestId.utf8())
        null
      }
    }

    /**
     * Node lifecycle commands on the worker. Results are status only: keys
     * and protected state never cross to JavaScript.
     */
    inner class Node internal constructor() {
      /**
       * Removes a paired server's pin and closes its streams; its grant stays on
       * the server. Whatever that machine granted this process no longer counts,
       * from before the forget is queued until after it ran (or failed): its
       * listener refuses until a session asked after it.
       */
      fun forget(
        instanceId: String,
        reply: Reply
      ) {
        if (isDestroyed()) return reply.reject(CANCELLED, "the module was destroyed")
        // Checked before anything: an id that is not one of ours could still name a machine in
        // Mesh Core without that machine being fenced here.
        if (!MeshInstance.isValid(instanceId)) {
          val invalid = MeshFailure.invalidInstance()
          return reply.reject(invalid.code, invalid.message.orEmpty())
        }
        transport.fence(instanceId)
        command(reply, after = { transport.unfence(instanceId) }) {
          NoliMeshNative.forget(requireHandle(), instanceId.utf8())
          null
        }
      }

      /**
       * Log out and reset: new identity, no pairings or enrolment, best-effort
       * provider logout. Every listener refuses from before the reset is queued
       * until after it ran: no grant made to the old identity counts
       * afterwards, also when the reset fails part way.
       */
      fun reset(reply: Reply) {
        if (isDestroyed()) return reply.reject(CANCELLED, "the module was destroyed")
        transport.fence(null)
        command(reply, after = { transport.unfence(null) }) {
          NoliMeshNative.reset(requireHandle())
          null
        }
      }

      /** The node's status read now, not the last published snapshot. */
      fun status(
        reply: Reply
      ) = command(reply) { NoliMeshNative.status(requireHandle()).toString(Charsets.UTF_8) }

      fun acknowledgeStateReset(reply: Reply) =
        command(reply) {
          NoliMeshNative.acknowledgeStateReset(requireHandle())
          null
        }

      /** Recovery after `start` failed with `state_unreadable`; refused (`busy`) while the node is open. */
      fun discardProtectedState(reply: Reply) =
        command(reply) {
          discardState()
          null
        }
    }

    /**
     * The loopback listeners. Binds run off the worker (they never touch
     * the node); waits and exchanges run on their machine's lane.
     */
    inner class Machines internal constructor() {
      /** Binds a machine's listener, refusing, once per process. */
      fun bindListener(
        instanceId: String,
        reply: Reply
      ) = offWorker(reply) { listenerValue(transport.bind(instanceId)) }

      fun setForwarding(
        instanceId: String,
        forwarding: Boolean,
        reply: Reply
      ) = deliver(reply) { listenerValue(transport.setForwarding(instanceId, forwarding)) }

      fun listeners(reply: Reply) = reply.resolve(transport.listeners().map(::listenerValue))

      fun lifecycle(reply: Reply) {
        val (foreground, epoch, listeners) = transport.snapshot()
        reply.resolve(
          lifecycleValue(
            LifecycleEvent(if (foreground) FOREGROUND else BACKGROUND, epoch, listeners)
          )
        )
      }

      fun waitReady(
        instanceId: String,
        timeoutMs: Int,
        reply: Reply
      ) = transport.waitReady(instanceId, timeoutMs) { result ->
        settle(reply, result.map { null })
      }

      fun exchange(
        instanceId: String,
        method: String,
        path: String,
        body: String?,
        reply: Reply
      ) {
        val request =
          try {
            MeshExchangeRequest(method, path, body)
          } catch (failure: MeshFailure) {
            return reply.reject(failure.code, failure.message.orEmpty())
          }
        transport.exchange(instanceId, request) { result ->
          settle(reply, result.map(::responseValue))
        }
      }
    }
  }

  /**
   * Stops the status thread, network reporting and the transport, and
   * closes the node. The product node stays open for the life of the
   * process; tests close theirs to free the process's one node.
   */
  fun close() {
    transport.shutdown()
    worker
      .submit {
        val (closing, reporter) =
          synchronized(lock) {
            (handle to networkReporter).also {
              handle = 0L
              networkReporter = null
            }
          }
        reporter?.stop()
        if (closing != 0L) NoliMeshNative.close(closing)
      }.get()
    statusThread?.join()
    val cancelled =
      synchronized(lock) {
        bridge = null
        latest = null
        waiters.toList().also { waiters.clear() }
      }
    cancelled.forEach { it.reply.reject(CANCELLED, "the mesh runtime closed") }
    lifecycle?.let { observed ->
      mainHandler.post { observed.removeObserver(lifecycleObserver) }
    }
    worker.shutdown()
    worker.awaitTermination(CLOSE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
  }

  // --- Worker thread ---------------------------------------------------

  private fun startNode(): Map<String, Any> {
    val opened = synchronized(lock) { handle } == 0L
    if (opened) openNode()
    return startValue(opened)
  }

  /**
   * Deletes the state that failed to open (`state_unreadable`) and its
   * platform keys, so the next start creates a new identity. The core
   * refuses while a node holds the directory; this refuses first while
   * this process has one open.
   */
  private fun discardState() {
    if (synchronized(lock) { handle } != 0L) {
      throw MeshFailure(
        "busy",
        "Noli Mesh is open; only state that failed to open can be discarded."
      )
    }
    NoliMeshNative.discardProtectedState(
      stateDir.absolutePath.utf8(),
      ProtectorBridge(protector)
    )
  }

  private fun openNode() {
    val abi = NoliMeshNative.abiVersion()
    val header = NoliMeshNative.headerAbiVersion()
    if (abi != header) {
      throw MeshFailure(
        "abi_mismatch",
        "Mesh Core mobile_c_abi $abi is linked; this app was built against $header.",
      )
    }
    val device = displayName()
    val openedBridge = ProtectorBridge(protector)
    val opened = NoliMeshNative.open(stateDir.absolutePath.utf8(), device.utf8(), openedBridge)
    val reporter =
      NetworkReporter(appContext) { json ->
        submit {
          reportNetwork(json)
          announceNetwork()
        }
      }
    val previous =
      synchronized(lock) {
        handle = opened
        opens += 1
        bridge = openedBridge
        // A node opened again numbers its status from the start.
        latest = null
        networkReporter.also { networkReporter = reporter }
      }
    // A node opened again after one was lost: the earlier reporter goes.
    previous?.stop()
    // Android: the network must be reported before anything enables.
    reportNetwork(reporter.currentReport())
    reporter.start()
    val generation = synchronized(lock) { opens }
    startStatusThread(opened, generation)
    val current =
      forgettingLost(opened, generation) {
        NoliMeshNative.statusWait(opened, 0L, NoliMeshNative.WAIT_FOREVER)
      }
    publish(current, opened, generation)
    // Cold start: a node the user left enabled is enabled again.
    if (isEnabled(current.json)) {
      meshCall("cold-start enable") { NoliMeshNative.enable(opened) }
    }
    if (lifecycleState.get() != FOREGROUND) suspendNode()
  }

  private fun reportNetwork(json: String) {
    val current = synchronized(lock) { handle }
    if (current == 0L) return
    try {
      NoliMeshNative.setNetwork(current, json.utf8())
      synchronized(lock) {
        networkReports += 1
        lastNetworkError = null
      }
    } catch (error: NoliMeshException) {
      synchronized(lock) { lastNetworkError = "${error.code}: ${error.message}" }
      Log.w(TAG, "network report refused: ${error.code} (${error.message})")
    }
  }

  /**
   * Worker: tells every view the device network changed, after the node
   * re-read it. Not in the background: JavaScript wakes nothing there.
   */
  private fun announceNetwork() {
    if (lifecycleState.get() != FOREGROUND) return
    val listeners = synchronized(lock) { networkListeners.values.toList() }
    listeners.forEach { it() }
  }

  private fun announceMachine(event: MeshMachineEvent) {
    val listeners = synchronized(lock) { machineListeners.values.toList() }
    listeners.forEach { it(event) }
  }

  /** In epoch order: an announcement overtaken by a newer one is dropped. */
  private fun announceLifecycle(event: LifecycleEvent) {
    lifecycleGate.send(event.epoch) {
      val listeners = synchronized(lock) { lifecycleListeners.values.toList() }
      listeners.forEach { it(event) }
    }
  }

  private fun suspendNode() {
    val current = synchronized(lock) { handle }
    // UNAVAILABLE is expected when stopping overruns: the core continues.
    if (current !=
      0L
    ) {
      meshCall("suspend") { NoliMeshNative.suspend(current, SUSPEND_TIMEOUT_MS) }
    }
    lifecycleState.compareAndSet(SUSPENDING, BACKGROUND)
  }

  /**
   * The node resumes, then JavaScript hears `foreground` with the
   * listeners. An Android process keeps its listeners bound in the
   * background, so none is rebound; each keeps refusing until its machine
   * grants a fresh session.
   */
  private fun foregroundOnWorker(requestedAt: Long) {
    // A background came since (its suspend is queued behind this, and the foreground
    // that follows it resumes), or the transport never left the foreground (a replayed
    // start): nothing to resume.
    if (!transport.foregroundWouldCommit(requestedAt)) return
    val current = synchronized(lock) { handle }
    if (current != 0L) meshCall("resume") { NoliMeshNative.resume(current) }
    val (epoch, listeners) = transport.enterForeground(rebind = false, requestedAt = requestedAt)
      ?: return
    announceLifecycle(LifecycleEvent(FOREGROUND, epoch, listeners))
  }

  private inline fun meshCall(
    what: String,
    call: () -> Unit
  ) {
    try {
      call()
    } catch (error: NoliMeshException) {
      Log.w(TAG, "$what: ${error.code} (${error.message})")
    }
  }

  // --- Status thread ---------------------------------------------------

  private fun startStatusThread(opened: Long, generation: Int) {
    val thread =
      Thread({ followStatus(opened, generation) }, "noli-mesh-status").apply {
        isDaemon = true
        start()
      }
    synchronized(lock) { statusThread = thread }
  }

  private fun followStatus(opened: Long, generation: Int) {
    var seq = 0L
    while (true) {
      val snapshot =
        try {
          NoliMeshNative.statusWait(opened, seq, NoliMeshNative.WAIT_FOREVER)
        } catch (error: NoliMeshException) {
          if (error.status == NoliMeshException.HANDLE) {
            lost(opened, generation)
            return
          }
          Log.w(TAG, "status wait: ${error.code}")
          try {
            Thread.sleep(STATUS_RETRY_MS)
          } catch (ignored: InterruptedException) {
            return
          }
          continue
        }
      seq = snapshot.seq
      publish(snapshot, opened, generation)
    }
  }

  /**
   * Mesh Core no longer knows [opened] (it lost the handle): it is forgotten, so the next start
   * opens a fresh node, and every wait on its status ends with `handle` rather than never.
   */
  private fun lost(opened: Long, generation: Int) {
    val ended =
      synchronized(lock) {
        // The open it came from, by generation too: a handle value Mesh Core gave again is not it.
        if (handle != opened || opens != generation) return
        handle = 0L
        latest = null
        waiters.toList().also { waiters.clear() }
      }
    ended.forEach { it.reply.reject("handle", "the Mesh node's handle was lost") }
  }

  /**
   * Keeps only the newest snapshot of the node that is open now, and resolves every waiter it
   * satisfies. One from another open (a node lost or replaced since) is dropped: it would restore
   * a dead node's status, or write an old node's into a new one's.
   */
  private fun publish(snapshot: NativeStatus, from: Long, generation: Int) {
    val seq = snapshot.seq.toULong()
    val satisfied =
      synchronized(lock) {
        if (handle != from || opens != generation) return
        val current = latest
        if (current != null && current.seq.toULong() >= seq) return
        latest = snapshot
        waiters.filter { it.afterSeq < seq }.also { waiters.removeAll(it.toSet()) }
      }
    val value = snapshotValue(snapshot)
    satisfied.forEach { it.reply.resolve(value) }
  }

  // --- Helpers ---------------------------------------------------------

  /** Tests only: queues [task] on the worker; what is queued after it waits behind it. */
  internal fun onWorkerForTests(task: () -> Unit): Boolean = submit(task)

  private fun submit(task: () -> Unit): Boolean =
    try {
      worker.execute(task)
      true
    } catch (ignored: RejectedExecutionException) {
      false
    }

  /** Runs [body] on a thread of its own (a bind waits for nothing but the kernel; it never queues behind a suspend). */
  private fun offWorker(
    reply: Reply,
    body: () -> Any?
  ) {
    val thread = Thread({ deliver(reply, body) }, "noli-mesh-bind").apply { isDaemon = true }
    try {
      thread.start()
    } catch (error: OutOfMemoryError) {
      // No thread for it (threads exhausted): the bind fails, rather than never answering.
      deliver(reply) { throw MeshFailure.bindFailed() }
    }
  }

  private fun requireHandle(): Long =
    synchronized(lock) { handle }.takeIf { it != 0L } ?: throw MeshFailure.notStarted()

  /** The open node and which open it is, or `not_started`. */
  private fun node(): Pair<Long, Int> =
    synchronized(lock) { handle to opens }.takeIf { it.first != 0L }
      ?: throw MeshFailure.notStarted()

  /**
   * Runs [body] on that open of the node; one that finds its handle lost forgets it at once, as the
   * status thread would when it catches up: the next start opens a fresh node.
   */
  private fun <T> forgettingLost(
    opened: Long,
    generation: Int,
    body: () -> T
  ): T =
    try {
      body()
    } catch (error: NoliMeshException) {
      if (error.status == NoliMeshException.HANDLE) lost(opened, generation)
      throw error
    }

  private fun startValue(opened: Boolean): Map<String, Any> =
    synchronized(lock) {
      mapOf(
        "abiVersion" to NoliMeshNative.abiVersion(),
        "opens" to opens,
        "opened" to opened,
        "forwardedDial" to NoliMeshNative.forwardedDialAvailable(),
      )
    }

  private fun diagnosticsValue(): Map<String, Any?> {
    // Read outside the lock: it asks ConnectivityManager.
    val network = synchronized(lock) { networkReporter }?.availability() ?: "unknown"
    val listeners = transport.listeners()
    val epoch = transport.currentEpoch
    return synchronized(lock) {
      mapOf(
        "opens" to opens,
        "open" to (handle != 0L),
        "waiters" to waiters.size,
        "statusSeq" to (latest?.seq?.toULong() ?: 0UL).toString(),
        "lifecycle" to lifecycleState.get(),
        "networkReports" to networkReports,
        "lastNetworkError" to lastNetworkError,
        "network" to network,
        "openFds" to (File("/proc/self/fd").list()?.size ?: -1),
        "moduleInstances" to moduleInstances,
        "liveModules" to liveModules,
        "listeners" to listeners.size,
        "forwarding" to listeners.count { it.mode == MeshListenerMode.FORWARDING },
        "epoch" to epoch.toString(),
      )
    }
  }

  private fun displayName(): String =
    Settings.Global
      .getString(appContext.contentResolver, Settings.Global.DEVICE_NAME)
      ?.takeIf { it.isNotBlank() } ?: Build.MODEL

  companion object {
    private const val TAG = "NoliMeshRuntime"
    const val MAX_WAITERS = 8
    const val FOREGROUND = "foreground"
    const val BACKGROUND = "background"
    const val SUSPENDING = "suspending"
    const val CANCELLED = "cancelled"
    const val TOO_MANY_WAITERS = "too_many_waiters"
    private const val SUSPEND_TIMEOUT_MS = 5_000
    private const val MAX_WAIT_MS = 60_000
    private const val STATUS_RETRY_MS = 1_000L
    private const val CLOSE_TIMEOUT_SECONDS = 10L

    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }

    @Volatile
    private var product: NoliMeshRuntime? = null

    /** The app's runtime: `noBackupFilesDir/noli-mesh`, Keystore protector, process lifecycle. */
    fun shared(context: Context): NoliMeshRuntime =
      product ?: synchronized(this) {
        product ?: NoliMeshRuntime(
          context,
          File(context.applicationContext.noBackupFilesDir, "noli-mesh"),
          KeystoreKeyProtector(),
          ProcessLifecycleOwner.get().lifecycle,
        ).also { product = it }
      }

    internal fun snapshotValue(snapshot: NativeStatus): Map<String, String> =
      mapOf("seq" to snapshot.seq.toULong().toString(), "json" to snapshot.json)

    internal fun listenerValue(listener: MeshListenerInfo): Map<String, Any> =
      buildMap {
        put("instanceId", listener.instanceId)
        put("port", listener.port)
        put("mode", listener.mode.value)
        listener.previousPort?.let { put("previousPort", it) }
      }

    internal fun lifecycleValue(event: LifecycleEvent): Map<String, Any> =
      mapOf(
        "phase" to event.phase,
        "epoch" to event.epoch.toString(),
        "listeners" to event.listeners.map(::listenerValue),
      )

    internal fun machineValue(event: MeshMachineEvent): Map<String, Any> =
      listenerValue(event.listener) + ("reason" to event.reason)

    private fun responseValue(response: MeshExchangeResponse): Map<String, Any> = mapOf(
      "status" to response.status,
      "body" to response.body
    )

    private fun isEnabled(json: String): Boolean =
      try {
        JSONObject(json).optBoolean("enabled", false)
      } catch (ignored: JSONException) {
        false
      }

    private fun String.utf8(): ByteArray = toByteArray(Charsets.UTF_8)

    /** Turns the shim's [NoliMeshException] into the transport's [MeshFailure] (same code). */
    private inline fun <T> meshFailure(call: () -> T): T =
      try {
        call()
      } catch (error: NoliMeshException) {
        throw MeshFailure(error.code, error.message.orEmpty())
      }

    private fun settle(
      reply: Reply,
      result: Result<Any?>
    ) = deliver(reply) { result.getOrThrow() }

    // Every failure must reach JavaScript as a coded rejection.
    @Suppress("TooGenericExceptionCaught")
    internal inline fun deliver(
      reply: Reply,
      body: () -> Any?
    ) {
      val outcome =
        try {
          Result.success(body())
        } catch (error: Exception) {
          Result.failure(error)
        } catch (error: LinkageError) {
          Result.failure(error)
        }
      outcome.fold(
        onSuccess = { reply.resolve(it) },
        onFailure = { error ->
          val (code, message) = rejectionOf(error)
          reply.reject(code, message)
        },
      )
    }

    internal fun rejectionOf(error: Throwable): Pair<String, String> =
      when (error) {
        is NoliMeshException -> error.code to error.message.orEmpty()
        is MeshFailure -> error.code to error.message.orEmpty()
        is java.util.concurrent.CancellationException ->
          CANCELLED to
            "the call was cancelled"
        is LinkageError -> {
          Log.e(TAG, "a native library failed to load", error)
          "internal" to "a native library failed to load"
        }
        else -> {
          Log.e(TAG, "unexpected runtime failure", error)
          "internal" to error.javaClass.simpleName
        }
      }
  }
}
