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
  /** After a rebind that landed on another port: the port before it. Never 0. */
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

    /**
     * Moves whenever everything the machine granted lapses (a denial, a
     * forget, a reset, a background). A denial, or a forwarded dial, only
     * counts in the generation it started in.
     */
    var generation = 1L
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

  /**
   * The port each listener had before a rebind moved it, kept until a foreground reports it: a
   * foreground that did not commit (a background came first) leaves it to the next one.
   */
  private val unreportedMoves = HashMap<String, Int>()

  /**
   * Forgets in progress, by machine, and resets or disconnects in progress
   * (every machine): while one is pending, no session answer grants anything.
   */
  private val fenced = HashMap<String, Int>()
  private var fencedAll = 0

  /** Serialises binds and rebinds. */
  private val bindLock = Any()

  /** Tests only: runs after a listener stopped forwarding, before its connections close. */
  private var beforeClosing: (() -> Unit)? = null

  internal var beforeClosingForTests: (() -> Unit)?
    get() = synchronized(lock) { beforeClosing }
    set(value) = synchronized(lock) { beforeClosing = value }

  /** Tests only: runs on a connection's lane just before its forwarded dial is checked and made. */
  @Volatile internal var beforeForwardedDialForTests: (() -> Unit)? = null

  /** Tests only: runs after each listener a foreground rebound, outside the transport's lock. */
  private var afterRebind: ((String) -> Unit)? = null

  internal var afterRebindForTests: ((String) -> Unit)?
    get() = synchronized(lock) { afterRebind }
    set(value) = synchronized(lock) { afterRebind = value }

  val currentEpoch: Long get() = synchronized(lock) { epoch }

  val isForeground: Boolean get() = synchronized(lock) { foreground }

  // --- Listeners ---------------------------------------------------------

  /** Binds [instanceId]'s listener, refusing, on a port of its own; a bound machine keeps its port. */
  fun bind(instanceId: String): MeshListenerInfo {
    MeshInstance.require(instanceId)
    synchronized(bindLock) {
      synchronized(lock) { machines[instanceId] }?.let { existing ->
        if (existing.listener.port == 0) {
          // Parity with iOS: an Android listener never fails while bound and is never rebound,
          // so a port of 0 here would come only from a failed rebind. Bound again after it was
          // left unbound: what was granted under the old
          // listener lapses and its connections close; then the port it last had, if free.
          synchronized(lock) {
            existing.mode = MeshListenerMode.REFUSING
            lapse(existing)
          }.forEach { it.close() }
          existing.listener.restore()
        }
        return synchronized(lock) {
          // JavaScript reads the port it is on now: a move not yet reported is old news.
          unreportedMoves.remove(instanceId)
          info(existing)
        }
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

  fun listeners(): List<MeshListenerInfo> = synchronized(lock) { sortedListeners() }

  /**
   * Where the transport is, read in one step: a JavaScript runtime that
   * starts late never sees a phase from one epoch with listeners from another.
   */
  fun snapshot(): Triple<Boolean, Long, List<MeshListenerInfo>> =
    synchronized(lock) { Triple(foreground, epoch, sortedListeners()) }

  /**
   * The node forgot [instanceId] (or, with null, was reset to a new
   * identity): whatever that machine granted no longer counts. Its listener
   * stays bound and refuses, its connections close, and session answers still
   * in flight change nothing.
   */
  fun invalidate(instanceId: String?) {
    synchronized(lock) { lapseAll(instanceId) }.forEach { it.close() }
  }

  /**
   * A forget of [instanceId], or a reset or disconnect (null), is about to be
   * queued: what the machines it covers granted lapses now, and until
   * [unfence] no session answer grants again.
   */
  fun fence(instanceId: String?) {
    synchronized(lock) {
      if (instanceId == null) fencedAll += 1 else fenced[instanceId] = (fenced[instanceId] ?: 0) + 1
      lapseAll(instanceId)
    }.forEach { it.close() }
  }

  /**
   * The fenced operation ran (or failed). In one step, every answer asked
   * while it was pending lapses and the fence lifts: only a session asked
   * from now on grants.
   */
  fun unfence(instanceId: String?) {
    synchronized(lock) {
      val closing = lapseAll(instanceId)
      if (instanceId == null) {
        fencedAll = maxOf(0, fencedAll - 1)
      } else {
        val left = (fenced[instanceId] ?: 1) - 1
        if (left > 0) fenced[instanceId] = left else fenced.remove(instanceId)
      }
      closing
    }.forEach { it.close() }
  }

  /** Lock held. [instanceId]'s grant lapses (null: every machine's) and its listener refuses. */
  private fun lapseAll(instanceId: String?): List<MeshForwarder> {
    val affected = if (instanceId ==
      null
    ) {
      machines.values.toList()
    } else {
      listOfNotNull(machines[instanceId])
    }
    return affected.flatMap { machine ->
      machine.mode = MeshListenerMode.REFUSING
      lapse(machine)
    }
  }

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
        if (machine.listener.port == 0) throw MeshFailure.bindFailed()
        if (machine.guardEpoch != epoch) throw MeshFailure.noGuard()
        machine.mode = MeshListenerMode.FORWARDING
        closing = emptyList()
      } else {
        machine.mode = MeshListenerMode.REFUSING
        closing = openForwarders(machine)
      }
      result = info(machine)
    }
    if (closing.isNotEmpty()) synchronized(lock) { beforeClosing }?.invoke()
    closing.forEach { it.close() }
    return result
  }

  // --- Lifecycle ---------------------------------------------------------

  /**
   * The app went to the background: synchronously, every listener refuses,
   * every bridged connection closes (including any another thread is
   * closing at the same time), every guard lapses and work in flight is
   * abandoned. Returns the new epoch and the listeners, read together.
   */
  fun enterBackground(): Pair<Long, List<MeshListenerInfo>> {
    val closing = ArrayList<MeshForwarder>()
    val now =
      synchronized(lock) {
        epoch += 1
        foreground = false
        for (machine in machines.values) {
          machine.mode = MeshListenerMode.REFUSING
          closing += lapse(machine)
        }
        epoch to sortedListeners()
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
    if (!foregroundWouldCommit(requestedAt)) return null
    if (rebind) {
      synchronized(bindLock) {
        for (machine in synchronized(lock) { machines.values.toList() }) {
          // A background that came meanwhile wins: no more listeners are touched for a stale resume.
          if (!foregroundWouldCommit(requestedAt)) return null
          // Interrupted: the rest keep their ports; one left unbound is bound again when asked.
          if (Thread.currentThread().isInterrupted) break
          // An unbound listener's previous port is the one it last had.
          val previous = machine.listener.port.takeIf { it != 0 } ?: machine.listener.lastBoundPort
          val now =
            try {
              machine.listener.rebind()
            } catch (error: MeshFailure) {
              0
            }
          // The first port not yet reported is the one JavaScript knows.
          if (now != previous && previous != 0) {
            synchronized(lock) { unreportedMoves.putIfAbsent(machine.instanceId, previous) }
          }
          synchronized(lock) { afterRebind }?.invoke(machine.instanceId)
        }
      }
    }
    return synchronized(lock) {
      // Stale, or the transport never left the foreground (a replayed start):
      // nothing to commit, and nothing in flight is abandoned. A move stays for the next one.
      if (epoch != requestedAt || foreground) return@synchronized null
      epoch += 1
      foreground = true
      val moved = HashMap(unreportedMoves)
      unreportedMoves.clear()
      epoch to
        machines.values.map { machine ->
          info(machine, moved[machine.instanceId]?.takeIf { it != machine.listener.port })
        }.sortedBy { it.instanceId }
    }
  }

  /**
   * Whether a foreground observed at [requestedAt] would still commit: no
   * background came since, and the transport is in the background.
   */
  fun foregroundWouldCommit(
    requestedAt: Long
  ): Boolean = synchronized(lock) {
    epoch == requestedAt &&
      !foreground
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
    // Numbered when it starts, so only answers newer than the last applied one count,
    // and tied to the epoch and generation it started in.
    val started =
      synchronized(lock) {
        val machine = machines[instanceId]
        when {
          machine == null -> Started(epoch, 0L, 0L)
          !request.isSession -> Started(epoch, machine.generation, 0L)
          else -> Started(
            epoch,
            machine.generation,
            ++machine.sessionsStarted,
            machine.listener.port != 0
          )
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
                if (currentEpoch != started.epoch) throw MeshFailure.cancelled()
                MeshExchange.perform(stream, request, options.exchange) {
                  currentEpoch !=
                    started.epoch
                }
              }
            }.mapFailure()
          }
        completion(settleExchange(instanceId, request, result, started))
      }
    if (!admitted) completion(Result.failure(MeshFailure.busy()))
  }

  // --- Tests and teardown --------------------------------------------------

  fun openConnections(instanceId: String): Int = synchronized(lock) {
    machines[instanceId]?.forwarders?.size
      ?: 0
  }

  internal fun forwardersForTests(instanceId: String): List<MeshForwarder> = synchronized(lock) {
    machines[instanceId]?.forwarders?.toList().orEmpty()
  }

  internal fun listenerForTests(instanceId: String): MeshListener? = synchronized(lock) {
    machines[instanceId]?.listener
  }

  /**
   * Closes every listener and connection (tests: the app keeps them for the process). Under
   * [bindLock], so no bind or rebind is creating a socket meanwhile, and a second call waits for
   * the first to have closed and joined everything.
   */
  fun shutdown() {
    synchronized(bindLock) {
      val all = synchronized(lock) { machines.values.toList().also { machines.clear() } }
      for (machine in all) {
        machine.listener.cancel()
        synchronized(lock) { openForwarders(machine) }.forEach { it.close() }
      }
    }
  }

  // --- Private ---------------------------------------------------------------

  private fun info(
    machine: Machine,
    previousPort: Int? = null
  ) = MeshListenerInfo(machine.instanceId, machine.listener.port, machine.mode, previousPort)

  /**
   * Lock held. The machine refused this phone: everything it granted lapses
   * ([lapse]). Returns the connections to close and the event to send:
   * always for a forwarded dial, which has no caller to tell, and for an
   * exchange only if the listener was forwarding.
   */
  private fun deny(
    machine: Machine,
    always: Boolean = false
  ): Pair<List<MeshForwarder>, MeshMachineEvent?> {
    val wasForwarding = machine.mode == MeshListenerMode.FORWARDING
    machine.mode = MeshListenerMode.REFUSING
    val closing = lapse(machine)
    return closing to
      if (wasForwarding || always) MeshMachineEvent(info(machine), MeshFailure.DENIED) else null
  }

  /**
   * Lock held. A session answer without the guard: the grant it had goes and
   * the listener refuses, but sessions asked after this one still count,
   * since their answers are newer.
   */
  private fun withdrawGuard(machine: Machine): Pair<List<MeshForwarder>, MeshMachineEvent?> {
    val wasForwarding = machine.mode == MeshListenerMode.FORWARDING
    machine.mode = MeshListenerMode.REFUSING
    machine.guardEpoch = 0
    // Dials made under the withdrawn grant are stale: their connections close here.
    machine.generation += 1
    val closing = openForwarders(machine)
    return closing to if (wasForwarding) MeshMachineEvent(info(machine), GUARD_LOST) else null
  }

  /**
   * Lock held. The machine's grant lapses, and so does every session answer
   * still in flight, and every denial or forwarded dial already started:
   * only a session asked from now on can grant again. Returns the
   * connections to close.
   */
  private fun lapse(machine: Machine): List<MeshForwarder> {
    machine.guardEpoch = 0
    machine.sessionApplied = machine.sessionsStarted
    machine.generation += 1
    return openForwarders(machine)
  }

  /** Lock held. Whether [instanceId] still forwards under the grant a call started with. */
  private fun isCurrent(
    instanceId: String,
    started: Long,
    generation: Long
  ): Boolean {
    val machine = machines[instanceId] ?: return false
    return epoch == started && machine.mode == MeshListenerMode.FORWARDING &&
      machine.generation == generation
  }

  /**
   * Lock held. The machine's open connections. They stay listed until they
   * have closed ([forget]), so any later teardown finds and waits for them.
   */
  private fun openForwarders(machine: Machine): List<MeshForwarder> = machine.forwarders.toList()

  /** Lock held. */
  private fun sortedListeners(): List<MeshListenerInfo> = machines.values.map {
    info(it)
  }.sortedBy { it.instanceId }

  /** Where an exchange started: its epoch, the machine's generation, and (a session) its number. */
  private data class Started(
    val epoch: Long,
    val generation: Long,
    val sequence: Long,
    /** Whether the listener was bound when it was asked: one asked while unbound grants nothing. */
    val bound: Boolean = true
  )

  /** What a session exchange's result says about the guard. */
  private enum class SessionAnswer {
    /** A 200 that carries `forwardedGuard: true`. */
    GRANTED,

    /** An answer without the guard, including one too large or malformed to read. */
    WITHHELD,

    /**
     * No answer (a dial that failed, a timeout, a cancel): nothing changes. A stream that drops
     * after the request went out reads as `protocol`, an answer it could not read.
     */
    NONE;

    companion object {
      fun of(result: Result<MeshExchangeResponse>): SessionAnswer {
        val response = result.getOrNull()
        if (response != null) {
          return if (response.status == HTTP_OK &&
            carriesGuard(response.body)
          ) {
            GRANTED
          } else {
            WITHHELD
          }
        }
        val code = (result.exceptionOrNull() as? MeshFailure)?.code
        return if (code == "protocol" || code == "too_large") WITHHELD else NONE
      }
    }
  }

  /** Applies a finished exchange to the machine's guard, unless the epoch moved. */
  private fun settleExchange(
    instanceId: String,
    request: MeshExchangeRequest,
    result: Result<MeshExchangeResponse>,
    started: Started
  ): Result<MeshExchangeResponse> {
    var changed: Pair<List<MeshForwarder>, MeshMachineEvent?> = emptyList<MeshForwarder>() to null
    // Parsed before the lock: the body is the machine's, of any shape.
    val answer = if (request.isSession) SessionAnswer.of(result) else SessionAnswer.NONE
    val outcome =
      synchronized(lock) {
        if (epoch != started.epoch) return@synchronized Result.failure(MeshFailure.cancelled())
        val machine = machines[instanceId] ?: return@synchronized result
        if ((result.exceptionOrNull() as? MeshFailure)?.code == MeshFailure.DENIED) {
          // A denial counts for the grants it was asked under. One from before a forget, a reset
          // or another denial is stale: the caller must not take it as this machine's word.
          if (machine.generation !=
            started.generation
          ) {
            return@synchronized Result.failure(MeshFailure.cancelled())
          }
          changed = deny(machine)
          return@synchronized result
        }
        if (answer == SessionAnswer.NONE) return@synchronized result
        // Asked while a forget, reset or disconnect was pending, or while unbound: it grants nothing.
        val fencedNow =
          fencedAll > 0 || fenced.containsKey(instanceId) || machine.listener.port == 0 ||
            !started.bound
        if (answer == SessionAnswer.GRANTED && fencedNow) {
          return@synchronized Result.failure(MeshFailure.cancelled())
        }
        // Older than an answer already applied, asked before a denial or a forget,
        // or sent before the machine was bound: it changes nothing, and the caller
        // must not act on what it says either.
        if (started.sequence <= machine.sessionApplied) {
          return@synchronized if (result.isSuccess) {
            Result.failure(
              MeshFailure.cancelled()
            )
          } else {
            result
          }
        }
        machine.sessionApplied = started.sequence
        if (answer == SessionAnswer.GRANTED) {
          machine.guardEpoch = epoch
        } else {
          // Whatever the machine granted before no longer counts.
          changed = withdrawGuard(machine)
        }
        result
      }
    changed.first.forEach { it.close() }
    changed.second?.let(onEvent)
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
          epoch to machine.generation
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
    val admitted =
      lanes.run(instanceId) { dialForwarded(forwarder, instanceId, started.first, started.second) }
    if (!admitted) forwarder.close()
  }

  private fun dialForwarded(
    forwarder: MeshForwarder,
    instanceId: String,
    started: Long,
    generation: Long
  ) {
    val dialer = dialerRef.get() ?: return forwarder.close()
    beforeForwardedDialForTests?.invoke()
    // Nothing is dialled for a connection that closed while it waited for a lane, or once its
    // grant is gone (a background, a refusing listener, a forget or a denial): the stream would
    // only be closed again.
    if (forwarder.isClosed || !synchronized(lock) { isCurrent(instanceId, started, generation) }) {
      return forwarder.close()
    }
    val dialled = runCatching { dialer.dial(instanceId, forwarded = true) }.mapFailure()
    dialled.onSuccess { stream ->
      if (synchronized(lock) { isCurrent(instanceId, started, generation) }) {
        forwarder.attach(stream)
      } else {
        // Late: a background, a refusing listener, a forget or a denial came meanwhile.
        stream.close()
        forwarder.close()
      }
    }
    dialled.onFailure { error ->
      if ((error as? MeshFailure)?.code != MeshFailure.DENIED) return@onFailure forwarder.close()
      // A denial counts only under the grant its dial started with: a stale one
      // must not revoke a grant the machine made since.
      var current = false
      val denied =
        synchronized(lock) {
          val machine = machines[instanceId]
          if (epoch != started || machine == null || machine.generation != generation) {
            return@synchronized emptyList<MeshForwarder>() to null
          }
          current = true
          deny(machine, always = true)
        }
      // The others close first, and the follower hears it, before answering this one waits a
      // moment for its client.
      denied.first.filter { it !== forwarder }.forEach { it.close() }
      denied.second?.let(onEvent)
      if (current) forwarder.reject(denied = true) else forwarder.close()
    }
  }

  private fun forget(
    forwarder: MeshForwarder,
    instanceId: String
  ) {
    synchronized(lock) { machines[instanceId]?.forwarders?.remove(forwarder) }
  }

  companion object {
    private const val HTTP_OK = 200
    private const val GUARD_LOST = "guard_lost"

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
