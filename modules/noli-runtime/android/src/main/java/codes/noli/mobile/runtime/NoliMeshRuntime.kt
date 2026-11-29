package codes.noli.mobile.runtime

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import codes.noli.mobile.client.NoliClientException
import codes.noli.mobile.client.PairedServer
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CancellationException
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
        message: String,
    )
}

/** A rejection with one of the module's own codes (`abi_mismatch`, `not_started`, ...). */
class RuntimeFailure(
    val code: String,
    message: String,
) : Exception(message)

/**
 * The process's one Mesh Core node and everything that must outlive a
 * JavaScript runtime: the handle, the key protector (kept until close), the
 * status thread, the network reporter, the lifecycle observer, the parked
 * `nextStatus` waiters and the one Noli client ([ClientFacade]) dialling
 * through the node. Module instances are [View]s onto it; a JavaScript
 * reload creates a new view, never a second node or client, and nothing
 * here closes the node or the client when a view goes away.
 *
 * Every Mesh Core call except the status wait runs on one worker thread, so
 * concurrent first `start` calls open once and lifecycle transitions
 * serialize with commands. The product owner is [shared] (fixed state
 * directory, Keystore protector, process lifecycle); tests construct their
 * own with a private directory and protector, and [close] it.
 */
class NoliMeshRuntime internal constructor(
    context: Context,
    private val stateDir: File,
    private val protector: KeyProtector,
    private val lifecycle: Lifecycle?,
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
    private var facade: ClientFacade? = null

    /** Each live view's listener for [announceNetwork]. Guarded by lock. */
    private val networkListeners = HashMap<View, () -> Unit>()

    // Kept from open until close: the core holds a reference through the JNI shim.
    private var bridge: ProtectorBridge? = null

    private val lifecycleState =
        AtomicReference(
            if (lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) != false) FOREGROUND else BACKGROUND,
        )

    private val lifecycleObserver =
        object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                lifecycleState.set(FOREGROUND)
                submit { resumeNode() }
            }

            override fun onStop(owner: LifecycleOwner) {
                lifecycleState.set(SUSPENDING)
                submit { suspendNode() }
            }
        }

    init {
        lifecycle?.let { observed -> mainHandler.post { observed.addObserver(lifecycleObserver) } }
    }

    private class Waiter(
        val view: View,
        val afterSeq: ULong,
        val reply: Reply,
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
        number: Int,
    ) {
        // Guarded by the runtime's lock.
        private var destroyed = false

        /** This view's use of the Noli client: consumer `js-<view>`. */
        val client = ClientView("js-$number") { synchronized(lock) { facade } }

        /** Mesh Core's outgoing pairing (`discover`, `pair_start`, `pair_confirm`, `pair_cancel`). */
        val pairing = Pairing()

        /** The node's lifecycle beyond on and off (`forget`, `reset`, state-reset acknowledgement, discard). */
        val node = Node()

        /** Opens the node once per process: `{abiVersion, opens, opened}`. */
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

        fun disconnect(reply: Reply) =
            command(reply) {
                NoliMeshNative.disconnect(requireHandle())
                null
            }

        /**
         * Resolves `{seq, json}` with the first snapshot newer than [afterSeq]
         * (a decimal u64; "0" for the current one), parking until the status
         * thread publishes one.
         */
        fun nextStatus(
            afterSeq: String,
            reply: Reply,
        ) {
            val after = afterSeq.toULongOrNull()
            var refusal: RuntimeFailure? = null
            val ready: NativeStatus? =
                synchronized(lock) {
                    val current = latest
                    refusal =
                        when {
                            after == null -> {
                                RuntimeFailure("invalid_argument", "afterSeq must be a decimal u64")
                            }

                            destroyed -> {
                                RuntimeFailure(CANCELLED, "the module was destroyed")
                            }

                            handle == 0L -> {
                                RuntimeFailure(NOT_STARTED, "the mesh runtime is not started")
                            }

                            current != null && current.seq.toULong() > after -> {
                                null
                            }

                            waiters.size >= MAX_WAITERS -> {
                                RuntimeFailure(TOO_MANY_WAITERS, "too many pending status requests")
                            }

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
         * waiters and client calls are cancelled and its consumer detached.
         */
        fun destroy() {
            val cancelled =
                synchronized(lock) {
                    if (!destroyed) liveModules -= 1
                    destroyed = true
                    networkListeners.remove(this)
                    waiters.filter { it.view === this }.also { waiters.removeAll(it.toSet()) }
                }
            cancelled.forEach { it.reply.reject(CANCELLED, "the module was destroyed") }
            client.destroy()
        }

        /**
         * Calls [listener] on the worker after each device network change has
         * been reported to the node, until this view is destroyed: JavaScript
         * then wakes the machines waiting for a retry.
         */
        fun onNetworkChanged(listener: () -> Unit) {
            synchronized(lock) { if (!destroyed) networkListeners[this] = listener }
        }

        private fun command(
            reply: Reply,
            body: () -> Any?,
        ) {
            if (synchronized(lock) { destroyed }) return reply.reject(CANCELLED, "the module was destroyed")
            if (!submit { deliver(reply, body) }) reply.reject(CANCELLED, "the mesh runtime is closed")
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
                reply: Reply,
            ) = command(reply) { NoliMeshNative.pairStart(requireHandle(), peerId.utf8()).toString(Charsets.UTF_8) }

            fun confirm(
                requestId: String,
                reply: Reply,
            ) = command(reply) {
                NoliMeshNative.pairConfirm(requireHandle(), requestId.utf8())
                null
            }

            fun cancel(
                requestId: String,
                reply: Reply,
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
            /** Removes a paired server's pin and closes its streams; its grant stays on the server. */
            fun forget(
                instanceId: String,
                reply: Reply,
            ) = command(reply) {
                NoliMeshNative.forget(requireHandle(), instanceId.utf8())
                null
            }

            /** Log out and reset: new identity, no pairings or enrolment, best-effort provider logout. */
            fun reset(reply: Reply) =
                command(reply) {
                    NoliMeshNative.reset(requireHandle())
                    null
                }

            /** The node's status read now, not the last published snapshot. */
            fun status(reply: Reply) =
                command(reply) { NoliMeshNative.status(requireHandle()).toString(Charsets.UTF_8) }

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
    }

    /** Test hook: hands [servers] to the client's `setServers` the way status changes do. */
    internal fun feedServers(servers: List<PairedServer>) {
        synchronized(lock) { facade }?.feedServers(servers)
    }

    /**
     * Stops the status thread, network reporting and the Noli client, and
     * closes the node. The product node stays open for the life of the
     * process; tests close theirs to free the process's one node and client
     * for the next test.
     */
    fun close() {
        worker
            .submit {
                val (closing, reporter, client) =
                    synchronized(lock) {
                        Triple(handle, networkReporter, facade).also {
                            handle = 0L
                            networkReporter = null
                            facade = null
                        }
                    }
                reporter?.stop()
                // The client dials through the node: it stops first.
                client?.shutdown()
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
        lifecycle?.let { observed -> mainHandler.post { observed.removeObserver(lifecycleObserver) } }
        worker.shutdown()
        worker.awaitTermination(CLOSE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    }

    // --- Worker thread ---------------------------------------------------

    private fun startNode(): Map<String, Any> {
        val (current, client) = synchronized(lock) { handle to facade }
        val failure =
            when {
                current == 0L -> openNode()
                client == null -> startClient(current, displayName())
                else -> null
            }
        failure?.let { throw it }
        return startValue(opened = current == 0L)
    }

    /**
     * Deletes the state that failed to open (`state_unreadable`) and its
     * platform keys, so the next start creates a new identity. The core
     * refuses while a node holds the directory; this refuses first while
     * this process has one open.
     */
    private fun discardState() {
        if (synchronized(lock) { handle } != 0L) {
            throw RuntimeFailure("busy", "Noli Mesh is open; only state that failed to open can be discarded.")
        }
        NoliMeshNative.discardProtectedState(stateDir.absolutePath.utf8(), ProtectorBridge(protector))
    }

    /**
     * Opens the node and starts the Noli client on it. Returns the rejection
     * `start` must end with when the client can't start: the node still
     * comes up (nothing is closed), `start` fails closed with `client_error`,
     * and a later `start` tries the client again.
     */
    private fun openNode(): RuntimeFailure? {
        val abi = NoliMeshNative.abiVersion()
        if (abi != NoliMeshNative.ABI_VERSION) {
            throw RuntimeFailure(
                "abi_mismatch",
                "Mesh Core speaks mobile C ABI $abi; this app is built for ${NoliMeshNative.ABI_VERSION}",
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
        synchronized(lock) {
            handle = opened
            opens += 1
            bridge = openedBridge
            networkReporter = reporter
        }
        val clientFailure = startClient(opened, device)
        // Android: the network must be reported before anything enables.
        reportNetwork(reporter.currentReport())
        reporter.start()
        startStatusThread(opened)
        val current = NoliMeshNative.statusWait(opened, 0L, NoliMeshNative.WAIT_FOREVER)
        publish(current)
        // Cold start: a node the user left enabled is enabled again.
        if (isEnabled(current.json)) {
            meshCall("cold-start enable") { NoliMeshNative.enable(opened) }
        }
        if (lifecycleState.get() != FOREGROUND) suspendNode()
        return clientFailure
    }

    /**
     * Starts the process's one Noli client on the node [opened] and feeds it
     * the paired servers of the newest status; returns the rejection for
     * `start` when it refuses (`client_error` with its UiError JSON).
     */
    @Suppress("TooGenericExceptionCaught")
    private fun startClient(
        opened: Long,
        device: String,
    ): RuntimeFailure? {
        val started =
            try {
                Result.success(ClientFacade.start(opened, appVersion(), device))
            } catch (error: Exception) {
                Result.failure(error)
            } catch (error: LinkageError) {
                Result.failure(error)
            }
        return started.fold(
            onSuccess = { client ->
                val current =
                    synchronized(lock) {
                        facade = client
                        latest
                    }
                current?.let { client.offerStatus(it.json) }
                null
            },
            onFailure = { error ->
                val (code, message) = rejectionOf(error)
                RuntimeFailure(code, message)
            },
        )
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
     * re-read it. Not in the background: JavaScript wakes nothing there, and
     * its return to the foreground wakes waiting machines anyway, so a
     * backgrounded app crosses into JavaScript for no network event.
     */
    private fun announceNetwork() {
        if (lifecycleState.get() != FOREGROUND) return
        val listeners = synchronized(lock) { networkListeners.values.toList() }
        listeners.forEach { it() }
    }

    private fun suspendNode() {
        val current = synchronized(lock) { handle }
        // UNAVAILABLE is expected when stopping overruns: the core continues.
        if (current != 0L) meshCall("suspend") { NoliMeshNative.suspend(current, SUSPEND_TIMEOUT_MS) }
        lifecycleState.compareAndSet(SUSPENDING, BACKGROUND)
    }

    private fun resumeNode() {
        val current = synchronized(lock) { handle }
        if (current != 0L) meshCall("resume") { NoliMeshNative.resume(current) }
    }

    private inline fun meshCall(
        what: String,
        call: () -> Unit,
    ) {
        try {
            call()
        } catch (error: NoliMeshException) {
            Log.w(TAG, "$what: ${error.code} (${error.message})")
        }
    }

    // --- Status thread ---------------------------------------------------

    private fun startStatusThread(opened: Long) {
        val thread =
            Thread({ followStatus(opened) }, "noli-mesh-status").apply {
                isDaemon = true
                start()
            }
        synchronized(lock) { statusThread = thread }
    }

    private fun followStatus(opened: Long) {
        var seq = 0L
        while (true) {
            val snapshot =
                try {
                    NoliMeshNative.statusWait(opened, seq, NoliMeshNative.WAIT_FOREVER)
                } catch (error: NoliMeshException) {
                    if (error.status == NoliMeshException.HANDLE) return
                    Log.w(TAG, "status wait: ${error.code}")
                    try {
                        Thread.sleep(STATUS_RETRY_MS)
                    } catch (ignored: InterruptedException) {
                        return
                    }
                    continue
                }
            seq = snapshot.seq
            publish(snapshot)
        }
    }

    /**
     * Keeps only the newest snapshot, resolves every waiter it satisfies and
     * hands its paired servers to the client.
     */
    private fun publish(snapshot: NativeStatus) {
        val seq = snapshot.seq.toULong()
        val (satisfied, client) =
            synchronized(lock) {
                val current = latest
                if (current != null && current.seq.toULong() >= seq) return
                latest = snapshot
                waiters.filter { it.afterSeq < seq }.also { waiters.removeAll(it.toSet()) } to facade
            }
        val value = snapshotValue(snapshot)
        satisfied.forEach { it.reply.resolve(value) }
        client?.offerStatus(snapshot.json)
    }

    // --- Helpers ---------------------------------------------------------

    private fun submit(task: () -> Unit): Boolean =
        try {
            worker.execute(task)
            true
        } catch (ignored: RejectedExecutionException) {
            false
        }

    private fun requireHandle(): Long =
        synchronized(lock) { handle }.takeIf { it != 0L }
            ?: throw RuntimeFailure(NOT_STARTED, "the mesh runtime is not started")

    private fun startValue(opened: Boolean): Map<String, Any> =
        synchronized(lock) {
            mapOf("abiVersion" to NoliMeshNative.ABI_VERSION, "opens" to opens, "opened" to opened)
        }

    private fun diagnosticsValue(): Map<String, Any?> {
        // Read outside the lock: it asks ConnectivityManager.
        val network = synchronized(lock) { networkReporter }?.availability() ?: "unknown"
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
                "client" to (facade != null),
                "consumers" to (facade?.consumers ?: 0),
            )
        }
    }

    private fun displayName(): String =
        Settings.Global
            .getString(appContext.contentResolver, Settings.Global.DEVICE_NAME)
            ?.takeIf { it.isNotBlank() } ?: Build.MODEL

    /** The app's `versionName`, sent to servers as the client version. */
    private fun appVersion(): String {
        val packages = appContext.packageManager
        val info =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packages.getPackageInfo(appContext.packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                packages.getPackageInfo(appContext.packageName, 0)
            }
        return info.versionName.orEmpty()
    }

    companion object {
        private const val TAG = "NoliMeshRuntime"
        const val MAX_WAITERS = 8
        const val FOREGROUND = "foreground"
        const val BACKGROUND = "background"
        const val SUSPENDING = "suspending"
        const val NOT_STARTED = "not_started"
        const val CANCELLED = "cancelled"
        const val TOO_MANY_WAITERS = "too_many_waiters"
        const val CLIENT_ERROR = "client_error"
        private const val SUSPEND_TIMEOUT_MS = 5_000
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

        private fun isEnabled(json: String): Boolean =
            try {
                JSONObject(json).optBoolean("enabled", false)
            } catch (ignored: JSONException) {
                false
            }

        private fun String.utf8(): ByteArray = toByteArray(Charsets.UTF_8)

        // Every failure must reach JavaScript as a coded rejection.
        @Suppress("TooGenericExceptionCaught")
        internal inline fun deliver(
            reply: Reply,
            body: () -> Any?,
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
                is NoliMeshException -> {
                    error.code to error.message.orEmpty()
                }

                is RuntimeFailure -> {
                    error.code to error.message.orEmpty()
                }

                // The client's UiError, verbatim.
                is NoliClientException.Ui -> {
                    Log.w(TAG, "Noli client: ${error.json}")
                    CLIENT_ERROR to error.json
                }

                is CancellationException -> {
                    CANCELLED to "the call was cancelled"
                }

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
