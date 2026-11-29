package codes.noli.mobile.runtime

import android.util.Log
import codes.noli.mobile.client.ClientConfig
import codes.noli.mobile.client.NoliClient
import codes.noli.mobile.client.NoliClientException
import codes.noli.mobile.client.PairedServer
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONException
import org.json.JSONObject
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The process's one Noli client (noli-client-mobile's [NoliClient]), dialling
 * the paired servers through the runtime's Mesh Core node. It lives as long
 * as the node: views never shut it down. Its calls run as coroutines in its
 * own scope (the library's Tokio runtime does the work), never on the UI or
 * JavaScript thread; each view's calls are children of that view's job.
 */
internal class ClientFacade private constructor(
    private val client: NoliClient,
    dispatcher: CoroutineDispatcher,
) {
    private val job = SupervisorJob()
    private val scope =
        CoroutineScope(
            job + dispatcher + CoroutineExceptionHandler { _, error -> Log.e(TAG, "client task failed", error) },
        )

    // `setServers` calls, one at a time; a newer list replaces one not yet sent.
    private val pending = Channel<List<PairedServer>>(Channel.CONFLATED)
    private val lock = Any()

    // Guarded by lock.
    private var fromStatus: List<PairedServer> = emptyList()
    private var attached = 0

    init {
        scope.launch {
            for (servers in pending) feed(servers)
        }
    }

    /** Consumers (views) attached to the client. */
    val consumers: Int get() = synchronized(lock) { attached }

    /** Feeds the status snapshot's paired servers when they differ from the last ones fed from status. */
    fun offerStatus(statusJson: String) {
        val servers = pairedServers(statusJson) ?: return
        synchronized(lock) {
            if (servers == fromStatus) return
            fromStatus = servers
        }
        feedServers(servers)
    }

    /** Queues [servers] for `setServers`. */
    fun feedServers(servers: List<PairedServer>) {
        pending.trySend(servers)
    }

    /** A job for one view's calls; cancelling it cancels only them. */
    fun viewJob(): Job = SupervisorJob(job)

    /**
     * Runs [body] as a child of [viewJob] and settles [reply] once: with its
     * value, its coded failure, or `cancelled` when the job is cancelled
     * first (cancelling drops the library's future, which ends its wait).
     */
    fun launch(
        viewJob: Job,
        reply: Reply,
        body: suspend (NoliClient) -> Any?,
    ) {
        val once = OnceReply(reply)
        scope
            .launch(viewJob) { NoliMeshRuntime.deliver(once) { body(client) } }
            .invokeOnCompletion { once.reject(NoliMeshRuntime.CANCELLED, "the call was cancelled") }
    }

    /** Registers [consumer] (call once per view). */
    fun attach(consumer: String) {
        client.attach(consumer)
        synchronized(lock) { attached += 1 }
    }

    /** Forgets [consumer] and closes its streams, off the caller's thread. */
    fun detach(consumer: String) {
        scope.launch {
            client.detach(consumer)
            synchronized(lock) { attached -= 1 }
        }
    }

    /**
     * Cancels every call, closes the client's connections and frees it, so
     * another client may start. Blocks; for closing a test runtime.
     */
    fun shutdown() {
        scope.cancel()
        pending.close()
        runBlocking { client.shutdown() }
        client.destroy()
    }

    private suspend fun feed(servers: List<PairedServer>) {
        try {
            client.setServers(servers)
        } catch (error: NoliClientException.Ui) {
            Log.w(TAG, "setServers refused: ${error.json}")
        }
    }

    /** Settles the wrapped reply at most once. */
    private class OnceReply(
        private val reply: Reply,
    ) : Reply {
        private val settled = AtomicBoolean(false)

        override fun resolve(value: Any?) {
            if (settled.compareAndSet(false, true)) reply.resolve(value)
        }

        override fun reject(
            code: String,
            message: String,
        ) {
            if (settled.compareAndSet(false, true)) reply.reject(code, message)
        }
    }

    companion object {
        private const val TAG = "NoliClientFacade"
        const val CLIENT_NAME = "Noli"

        /**
         * Starts the process's one client on the open node [meshHandle].
         * Throws [NoliClientException.Ui] when the library refuses (another
         * client running, a Mesh Core ABI it doesn't speak, ...).
         */
        fun start(
            meshHandle: Long,
            clientVersion: String,
            device: String,
            dispatcher: CoroutineDispatcher = Dispatchers.Default,
        ): ClientFacade =
            ClientFacade(
                NoliClient(ClientConfig(meshHandle.toULong(), CLIENT_NAME, clientVersion, device)),
                dispatcher,
            )

        /** Status `servers` as the client's paired servers; null when the JSON can't be read. */
        fun pairedServers(statusJson: String): List<PairedServer>? =
            try {
                val servers = JSONObject(statusJson).optJSONArray("servers")
                (0 until (servers?.length() ?: 0)).mapNotNull { index ->
                    servers?.getJSONObject(index)?.let { server ->
                        PairedServer(
                            instanceId = server.getString("instance_id"),
                            nameOverride = if (server.isNull("name")) null else server.getString("name"),
                            hostname = null,
                        )
                    }
                }
            } catch (ignored: JSONException) {
                null
            }
    }
}

/**
 * One JavaScript runtime's use of the Noli client. Its consumer
 * (`js-<view>`) is attached on first stream use; [destroy] cancels the view's
 * calls (parked `nextMachines` and `nextBatch` reject `cancelled`) and
 * detaches the consumer. Before the runtime has started a client, calls
 * reject `not_started`. Machine retries and journaled mutations are on
 * [journal].
 */
class ClientView internal constructor(
    private val consumer: String,
    private val facadeOf: () -> ClientFacade?,
) {
    private class Binding(
        val facade: ClientFacade,
        val job: Job,
    )

    private val lock = Any()

    // Guarded by lock.
    private var destroyed = false
    private var binding: Binding? = null
    private var attached = false

    /** The machine snapshot JSON. */
    fun machines(reply: Reply) = launch(reply) { it.machines() }

    /** The first machine snapshot after revision [after] ("0" for the first); null once the client stops. */
    fun nextMachines(
        after: String,
        reply: Reply,
    ) = launch(reply) { it.nextMachines(after) }

    /** Runs one command (`call` JSON) on a machine; resolves the `result` JSON. */
    fun call(
        machineId: String,
        call: String,
        reply: Reply,
    ) = launch(reply) { it.call(machineId, call) }

    /** Machine retries and journaled mutations through this view. */
    val journal = ClientJournal(this)

    /**
     * Opens a stream for this view's consumer, resuming a durable one after the
     * committed checkpoint [from] (`checkpoint` JSON) when given; resolves the stream id.
     */
    fun openStream(
        machineId: String,
        request: String,
        from: String?,
        reply: Reply,
    ) = launch(reply) {
        attachOnce()
        it.open(consumer, machineId, request, from)
    }

    fun closeStream(
        machineId: String,
        streamId: String,
        reply: Reply,
    ) = launch(reply) {
        it.close(consumer, machineId, streamId)
        null
    }

    /** This view's batch after [applied] (acknowledging it); null when the consumer is gone. */
    fun nextBatch(
        applied: String,
        reply: Reply,
    ) = launch(reply) {
        attachOnce()
        it.nextBatch(consumer, applied)
    }

    internal fun destroy() {
        val (bound, wasAttached) =
            synchronized(lock) {
                destroyed = true
                (binding to attached).also { attached = false }
            }
        bound?.job?.cancel()
        if (wasAttached) bound?.facade?.detach(consumer)
    }

    internal fun launch(
        reply: Reply,
        body: suspend (NoliClient) -> Any?,
    ) {
        val bound =
            synchronized(lock) {
                if (destroyed) {
                    null
                } else {
                    binding ?: facadeOf()?.let { Binding(it, it.viewJob()) }.also { binding = it }
                }
            }
        when {
            bound != null -> bound.facade.launch(bound.job, reply, body)
            synchronized(lock) { destroyed } -> reply.reject(NoliMeshRuntime.CANCELLED, "the module was destroyed")
            else -> reply.reject(NoliMeshRuntime.NOT_STARTED, "the Noli client is not started")
        }
    }

    private fun attachOnce() {
        synchronized(lock) {
            if (destroyed) throw CancellationException("the module was destroyed")
            if (!attached) {
                checkNotNull(binding).facade.attach(consumer)
                attached = true
            }
        }
    }
}

/**
 * A view's machine retries and journaled mutations: `admit` allocates a
 * mutation's operation without sending anything, `dispatch` sends it once,
 * `operationStatus` asks its server what became of it and never sends it.
 * Calls belong to the view (they end `cancelled` when it is destroyed).
 */
class ClientJournal internal constructor(
    private val view: ClientView,
) {
    /** The user's retry: skips a backoff wait or leaves any `failed`. */
    fun reconnect(
        machineId: String,
        reply: Reply,
    ) = view.launch(reply) {
        it.reconnect(machineId)
        null
    }

    /** An automatic wakeup; the client retries the machine only if it waits for one. */
    fun wake(
        machineId: String,
        reply: Reply,
    ) = view.launch(reply) {
        it.wake(machineId)
        null
    }

    /** Admits a mutation (`call` JSON) without sending it; resolves its `operation` JSON. */
    fun admit(
        machineId: String,
        call: String,
        reply: Reply,
    ) = view.launch(reply) { it.admit(machineId, call) }

    /** Sends an admitted `operation` with its `call`, once; resolves the `result` JSON. */
    fun dispatch(
        operation: String,
        call: String,
        reply: Reply,
    ) = view.launch(reply) { it.dispatch(operation, call) }

    /** What became of a stored `operation`, from its server's receipt; never sends it. */
    fun operationStatus(
        operation: String,
        reply: Reply,
    ) = view.launch(reply) { it.operationStatus(operation) }
}
