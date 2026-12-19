package codes.noli.mobile.mesh.transport

import java.io.IOException
import java.net.Socket

/** What a listener does with an accepted connection. */
enum class MeshListenerMode(
  val value: String
) {
  /** Closed at once. */
  REFUSING("refusing"),

  /** Bridged to one forwarded dial. */
  FORWARDING("forwarding")
}

data class MeshListenerInfo(
  val instanceId: String,
  val port: Int,
  val mode: MeshListenerMode,
  /** After a rebind: the port before it, when it changed. */
  val previousPort: Int? = null
)

/**
 * A change the transport made on its own: `denied` (the machine refused this
 * phone) or `guard_lost` (a session answer came back without the forwarded guard).
 */
data class MeshMachineEvent(
  val listener: MeshListenerInfo,
  val reason: String
)

/**
 * Every paired machine's loopback listener, and the rules for when one may
 * forward (`.noli-port/PORT-PLAN.md` §5.2):
 *
 * - A listener is bound once per process, starts refusing, and stays bound.
 * - It forwards only in the foreground, only with a forwarded dial in the
 *   linked Mesh Core, and only after a fresh `POST /api/mesh/session` grant
 *   in the current epoch that carries `forwardedGuard: true`. A later
 *   session answer without the guard, or a machine that denies this phone,
 *   sends it back to refusing and closes its connections.
 * - The epoch moves at every background and foreground. A wait, exchange or
 *   dial that started in an older epoch is abandoned: its result is
 *   discarded and a stream it returns late is closed.
 */
class MeshTransport(
  dialer: MeshDialer,
  private val options: Options = Options(),
  private val onEvent: (MeshMachineEvent) -> Unit
) {
  data class Options(
    /** Forwarded dials in flight per machine. */
    val laneLimit: Int = 16,
    /**
     * Waits and exchanges in flight per machine, on lanes of their own: other
     * apps opening a listener's port can fill the dial lanes, never these, so
     * the session refresh that notices a lost guard always gets through.
     */
    val controlLaneLimit: Int = 8,
    /** Forwarded connections open per machine. */
    val connectionLimit: Int = 64,
    val exchange: MeshExchangeLimits = MeshExchangeLimits()
  )

  private class Machine(
    val instanceId: String,
    val listener: MeshListener
  ) {
    var mode = MeshListenerMode.REFUSING

    /** The epoch of the last guarded session grant, or 0. */
    var guardEpoch = 0L

    /**
     * Session exchanges started, and the newest one whose answer was applied:
     * answers apply in the order the requests were made, never older over newer.
     */
    var sessionsStarted = 0L
    var sessionApplied = 0L
    val forwarders = LinkedHashSet<MeshForwarder>()
  }

  private val dialerRef = java.lang.ref.WeakReference(dialer)

  /** Forwarded dials. */
  val lanes = MeshLanes(options.laneLimit)

  /** Waits and exchanges: the follower's own calls. */
  val controlLanes = MeshLanes(options.controlLaneLimit)

  /** Calls in flight for [instanceId], on both kinds of lane. */
  fun inFlight(instanceId: String): Int =
    lanes.inFlight(instanceId) + controlLanes.inFlight(instanceId)

  private val lock = Any()
  private val machines = HashMap<String, Machine>()
  private var epoch = 1L
  private var foreground = true

  /** Serialises binds and rebinds. */
  private val bindLock = Any()

  val currentEpoch: Long get() = synchronized(lock) { epoch }

  val isForeground: Boolean get() = synchronized(lock) { foreground }

  // --- Listeners ---------------------------------------------------------

  /** Binds [instanceId]'s listener, refusing, on a port of its own; a bound machine keeps its port. */
  fun bind(instanceId: String): MeshListenerInfo {
    MeshInstance.require(instanceId)
    synchronized(bindLock) {
      synchronized(lock) { machines[instanceId] }?.let { existing ->
        // A listener a failed rebind left unbound gets a port again.
        if (existing.listener.port == 0) existing.listener.bind(0)
        return synchronized(lock) { info(existing) }
      }
      val listener = MeshListener(instanceId) { socket -> accepted(socket, instanceId) }
      listener.bind(0)
      val machine = Machine(instanceId, listener)
      return synchronized(lock) {
        machines[instanceId] = machine
        info(machine)
      }
    }
  }

  fun listeners(): List<MeshListenerInfo> = synchronized(lock) {
    machines.values.map { info(it) }
  }.sortedBy { it.instanceId }

  /** Switches a bound listener. Forwarding is refused unless every rule holds; refusing always succeeds. */
  fun setForwarding(
    instanceId: String,
    forwarding: Boolean
  ): MeshListenerInfo {
    MeshInstance.require(instanceId)
    val available = dialerRef.get()?.forwardedDialAvailable ?: false
    val closing: List<MeshForwarder>
    val result: MeshListenerInfo
    synchronized(lock) {
      val machine =
        machines[instanceId]
          ?: throw MeshFailure("state", "That machine has no listener yet.")
      if (forwarding) {
        if (!available) throw MeshFailure.forwardedDialUnavailable()
        if (!foreground) throw MeshFailure.background()
        if (machine.guardEpoch != epoch) throw MeshFailure.noGuard()
        machine.mode = MeshListenerMode.FORWARDING
        closing = emptyList()
      } else {
        machine.mode = MeshListenerMode.REFUSING
        closing = takeForwarders(machine)
      }
      result = info(machine)
    }
    closing.forEach { it.close() }
    return result
  }

  // --- Lifecycle ---------------------------------------------------------

  /**
   * The app went to the background: synchronously, every listener refuses,
   * every bridged connection closes, every guard lapses and work in flight
   * is abandoned. Returns the new epoch.
   */
  fun enterBackground(): Long {
    val closing = ArrayList<MeshForwarder>()
    val now =
      synchronized(lock) {
        epoch += 1
        foreground = false
        for (machine in machines.values) {
          machine.mode = MeshListenerMode.REFUSING
          machine.guardEpoch = 0
          closing += takeForwarders(machine)
        }
        epoch
      }
    closing.forEach { it.close() }
    return now
  }

  /**
   * The app is back. With [rebind] every listener is bound again (iOS only
   * needs it). Listeners stay refusing until a fresh guarded session lets
   * each forward.
   *
   * [requestedAt] is [currentEpoch] read when the foreground was observed.
   * The transition commits only if no background came since, so a
   * foreground queued behind a busy worker never reopens the transport after
   * a later background. Returns the new epoch and the listeners, or null
   * when the transition was stale.
   */
  fun enterForeground(
    rebind: Boolean,
    requestedAt: Long
  ): Pair<Long, List<MeshListenerInfo>>? {
    if (currentEpoch != requestedAt) return null
    val moved = HashMap<String, Int>()
    if (rebind) {
      synchronized(bindLock) {
        for (machine in synchronized(lock) { machines.values.toList() }) {
          val previous = machine.listener.port
          val now =
            try {
              machine.listener.rebind()
            } catch (error: MeshFailure) {
              0
            }
          if (now != previous) moved[machine.instanceId] = previous
        }
      }
    }
    return synchronized(lock) {
      if (epoch != requestedAt) return@synchronized null
      epoch += 1
      foreground = true
      epoch to
        machines.values.map { info(it, moved[it.instanceId]) }.sortedBy { it.instanceId }
    }
  }

  // --- Calls on a machine's lane -----------------------------------------

  /** `noli_mesh_wait_ready` for one machine, on its lane. */
  fun waitReady(
    instanceId: String,
    timeoutMs: Int,
    completion: (Result<Unit>) -> Unit
  ) {
    if (!MeshInstance.isValid(
        instanceId
      )
    ) {
      return completion(Result.failure(MeshFailure.invalidInstance()))
    }
    val started = currentEpoch
    val admitted =
      controlLanes.run(instanceId) {
        val dialer = dialerRef.get()
        val result =
          if (dialer == null) {
            Result.failure(MeshFailure.notStarted())
          } else {
            runCatching { dialer.waitReady(instanceId, timeoutMs) }.mapFailure()
          }
        completion(
          if (currentEpoch == started) {
            result
          } else {
            Result.failure(MeshFailure.cancelled())
          }
        )
      }
    if (!admitted) completion(Result.failure(MeshFailure.busy()))
  }

  /** One allowed request over an unforwarded dial, on the machine's lane. A session answer updates the guard. */
  fun exchange(
    instanceId: String,
    request: MeshExchangeRequest,
    completion: (Result<MeshExchangeResponse>) -> Unit
  ) {
    if (!MeshInstance.isValid(
        instanceId
      )
    ) {
      return completion(Result.failure(MeshFailure.invalidInstance()))
    }
    val started = currentEpoch
    // Numbered when it starts, so only answers newer than the last applied one count.
    val sequence =
      if (!request.isSession) {
        0L
      } else {
        synchronized(lock) {
          machines[instanceId]?.let { machine -> ++machine.sessionsStarted }
            ?: 0L
        }
      }
    val admitted =
      controlLanes.run(instanceId) {
        val dialer = dialerRef.get()
        val result =
          if (dialer == null) {
            Result.failure(MeshFailure.notStarted())
          } else {
            runCatching {
              dialer.dial(instanceId, forwarded = false).use { stream ->
                // A dial that completes after a background sends nothing:
                // the stream carries this phone's identity.
                MeshExchange.perform(stream, request, options.exchange) { currentEpoch != started }
              }
            }.mapFailure()
          }
        completion(settleExchange(instanceId, request, result, started, sequence))
      }
    if (!admitted) completion(Result.failure(MeshFailure.busy()))
  }

  // --- Tests and teardown --------------------------------------------------

  fun openConnections(instanceId: String): Int = synchronized(lock) {
    machines[instanceId]?.forwarders?.size
      ?: 0
  }

  internal fun listenerForTests(instanceId: String): MeshListener? = synchronized(lock) {
    machines[instanceId]?.listener
  }

  /** Closes every listener and connection (tests: the app keeps them for the process). */
  fun shutdown() {
    val all = synchronized(lock) { machines.values.toList().also { machines.clear() } }
    for (machine in all) {
      machine.listener.cancel()
      synchronized(lock) { takeForwarders(machine) }.forEach { it.close() }
    }
  }

  // --- Private ---------------------------------------------------------------

  private fun info(
    machine: Machine,
    previousPort: Int? = null
  ) = MeshListenerInfo(machine.instanceId, machine.listener.port, machine.mode, previousPort)

  /** Lock held. */
  private fun takeForwarders(
    machine: Machine
  ): List<MeshForwarder> = machine.forwarders.toList().also { machine.forwarders.clear() }

  /** Applies a finished exchange to the machine's guard, unless the epoch moved. */
  private fun settleExchange(
    instanceId: String,
    request: MeshExchangeRequest,
    result: Result<MeshExchangeResponse>,
    started: Long,
    sequence: Long
  ): Result<MeshExchangeResponse> {
    var event: MeshMachineEvent? = null
    var closing: List<MeshForwarder> = emptyList()
    val response = result.getOrNull()
    // Parsed before the lock: the body is the machine's, of any shape.
    val guarded =
      request.isSession && response != null && response.status == 200 && carriesGuard(response.body)
    val outcome =
      synchronized(lock) {
        if (epoch != started) return@synchronized Result.failure(MeshFailure.cancelled())
        val machine = machines[instanceId] ?: return@synchronized result
        val failure = result.exceptionOrNull() as? MeshFailure
        when {
          response != null && request.isSession -> {
            // Older than an answer already applied (or sent before the machine was bound): it changes nothing.
            if (sequence <= machine.sessionApplied) return@synchronized result
            machine.sessionApplied = sequence
            if (guarded) {
              machine.guardEpoch = epoch
            } else {
              // The machine answered without the guard: whatever it granted before no longer counts.
              machine.guardEpoch = 0
              if (machine.mode == MeshListenerMode.FORWARDING) {
                machine.mode = MeshListenerMode.REFUSING
                closing = takeForwarders(machine)
                event = MeshMachineEvent(info(machine), "guard_lost")
              }
            }
          }

          failure?.code == MeshFailure.DENIED -> {
            machine.guardEpoch = 0
            if (machine.mode == MeshListenerMode.FORWARDING) {
              machine.mode = MeshListenerMode.REFUSING
              closing = takeForwarders(machine)
            }
            event = MeshMachineEvent(info(machine), MeshFailure.DENIED)
          }
        }
        result
      }
    closing.forEach { it.close() }
    event?.let(onEvent)
    return outcome
  }

  /** A connection accepted by [instanceId]'s listener. */
  private fun accepted(
    socket: Socket,
    instanceId: String
  ) {
    val forwarder = MeshForwarder(socket) { closed -> forget(closed, instanceId) }
    val started =
      synchronized(lock) {
        val machine = machines[instanceId]
        if (!foreground || machine == null || machine.mode != MeshListenerMode.FORWARDING ||
          machine.guardEpoch != epoch || machine.forwarders.size >= options.connectionLimit
        ) {
          null
        } else {
          machine.forwarders += forwarder
          epoch
        }
      }
    if (started == null) {
      try {
        socket.close()
      } catch (ignored: IOException) {
        // Refused either way.
      }
      return
    }
    val admitted = lanes.run(instanceId) { dialForwarded(forwarder, instanceId, started) }
    if (!admitted) forwarder.close()
  }

  private fun dialForwarded(
    forwarder: MeshForwarder,
    instanceId: String,
    started: Long
  ) {
    val dialer = dialerRef.get() ?: return forwarder.close()
    val dialled = runCatching { dialer.dial(instanceId, forwarded = true) }.mapFailure()
    dialled.onSuccess { stream ->
      val current = synchronized(lock) {
        epoch == started &&
          machines[instanceId]?.mode == MeshListenerMode.FORWARDING
      }
      if (current) {
        forwarder.attach(stream)
      } else {
        // Late: the app went to the background or the listener stopped forwarding meanwhile.
        stream.close()
        forwarder.close()
      }
    }
    dialled.onFailure { error ->
      if ((error as? MeshFailure)?.code !=
        MeshFailure.DENIED
      ) {
        return@onFailure forwarder.close()
      }
      // A denial counts only in the epoch its dial started in: a stale one
      // must not revoke a grant the machine made since.
      var current = false
      var event: MeshMachineEvent? = null
      val closing =
        synchronized(lock) {
          val machine = machines[instanceId]
          if (epoch != started || machine == null) return@synchronized emptyList()
          current = true
          machine.guardEpoch = 0
          if (machine.mode != MeshListenerMode.FORWARDING) return@synchronized emptyList()
          machine.mode = MeshListenerMode.REFUSING
          event = MeshMachineEvent(info(machine), MeshFailure.DENIED)
          takeForwarders(machine).filter { it !== forwarder }
        }
      if (current) forwarder.reject(denied = true) else forwarder.close()
      closing.forEach { it.close() }
      event?.let(onEvent)
    }
  }

  private fun forget(
    forwarder: MeshForwarder,
    instanceId: String
  ) {
    synchronized(lock) { machines[instanceId]?.forwarders?.remove(forwarder) }
  }

  companion object {
    /** Whether a session grant's JSON carries `forwardedGuard: true`, exactly, in a strictly valid document. */
    fun carriesGuard(body: String): Boolean = StrictJson.topLevelTrue(body, "forwardedGuard")

    private fun <T> Result<T>.mapFailure(): Result<T> =
      exceptionOrNull()?.let { error ->
        if (error is MeshFailure) {
          this
        } else {
          Result.failure(
            MeshFailure("internal", "The Mesh call failed unexpectedly.")
          )
        }
      } ?: this
  }
}
