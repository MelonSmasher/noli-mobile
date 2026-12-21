package codes.noli.mobile.mesh.transport

/**
 * Per-machine threads for the Mesh calls that block on one machine:
 * `noli_mesh_wait_ready`, `exchange()` and dials. Each call gets a thread of
 * its own, counted against its machine, so a slow or unreachable machine
 * never holds up another machine, the serial lifecycle worker or a
 * background suspend. A machine with [limit] calls in flight refuses more
 * until one ends, which bounds what one machine (or another app opening its
 * port in a loop) can take.
 */
class MeshLanes(
  val limit: Int = 16
) {
  private val lock = Any()
  private val running = HashMap<String, Int>()

  /** Runs [work] on a new thread for [instanceId]; false (and nothing runs) at the limit. */
  fun run(
    instanceId: String,
    work: () -> Unit
  ): Boolean {
    synchronized(lock) {
      val current = running[instanceId] ?: 0
      if (current >= limit) return false
      running[instanceId] = current + 1
    }
    val thread =
      Thread(
        {
          try {
            work()
          } finally {
            finished(instanceId)
          }
        },
        "noli-mesh-lane",
      ).apply { isDaemon = true }
    try {
      thread.start()
    } catch (error: OutOfMemoryError) {
      // No thread to run it on (threads exhausted): nothing runs, and the slot is given back.
      finished(instanceId)
      return false
    }
    return true
  }

  fun inFlight(instanceId: String): Int = synchronized(lock) { running[instanceId] ?: 0 }

  private fun finished(instanceId: String) {
    synchronized(lock) {
      val left = (running[instanceId] ?: 1) - 1
      if (left > 0) running[instanceId] = left else running.remove(instanceId)
    }
  }
}
