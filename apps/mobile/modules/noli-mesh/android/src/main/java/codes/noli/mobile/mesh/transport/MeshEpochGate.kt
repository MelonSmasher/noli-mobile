package codes.noli.mobile.mesh.transport

/**
 * Lifecycle announcements in epoch order. The background and the foreground
 * are announced from different threads, so one computed before a newer one
 * can reach the gate after it: that one is dropped, and JavaScript never sees
 * the phase go back to an older epoch.
 */
class MeshEpochGate {
  private val lock = Any()
  private var last = 0L

  /**
   * Runs [body] if [epoch] is newer than every epoch sent before. The gate is
   * held while it runs, so sends happen in the order they were admitted.
   */
  fun send(
    epoch: Long,
    body: () -> Unit
  ): Boolean = synchronized(lock) {
    if (epoch <= last) return false
    last = epoch
    body()
    true
  }
}
