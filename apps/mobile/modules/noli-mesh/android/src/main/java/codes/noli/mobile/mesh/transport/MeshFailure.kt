package codes.noli.mobile.mesh.transport

/**
 * A failed Mesh call: the C ABI's `NOLI_MESH_E_*` code, or one of the
 * module's own codes, with a static English message. Codes are the strings
 * JavaScript sees (`apps/mobile/modules/noli-mesh/src/errors.ts`).
 */
class MeshFailure(
  val code: String,
  message: String
) : Exception(message) {
  override fun toString(): String = "$code: $message"

  companion object {
    fun notStarted() = MeshFailure("not_started", "The mesh runtime has not started.")

    fun cancelled() =
      MeshFailure(
        "cancelled",
        "The app went to the background, or the JavaScript runtime that asked has gone.",
      )

    fun invalidInstance() =
      MeshFailure("invalid_argument", "A paired machine is named by its 64-hex instance id.")

    fun notAllowed() =
      MeshFailure(
        "not_allowed",
        "Only the Mesh session, update and descriptor requests go over an unforwarded stream.",
      )

    fun timedOut() = MeshFailure("unavailable", "The paired machine did not answer in time.")

    fun tooLarge() = MeshFailure(
      "too_large",
      "The paired machine's answer is larger than this app accepts."
    )

    fun busy() = MeshFailure("busy", "Too many requests to this machine are already open.")

    fun background() = MeshFailure(
      "background",
      "Listeners forward only while the app is in the foreground."
    )

    fun noGuard() =
      MeshFailure(
        "no_guard",
        "This machine has not granted a session with the forwarded guard since the app came to the foreground.",
      )

    fun forwardedDialUnavailable() = MeshFailure(
      "unsupported",
      "The linked Mesh Core has no forwarded dial."
    )

    fun denied() = MeshFailure("denied", "This machine no longer accepts this device.")

    fun bindFailed() = MeshFailure(
      "bind_failed",
      "A loopback port for the paired machine could not be opened."
    )

    fun protocol(message: String) = MeshFailure("protocol", message)

    const val DENIED = "denied"
  }
}

/** A paired machine's instance id: 64 lowercase hex characters, as Mesh Core reports it in status `servers`. */
object MeshInstance {
  fun isValid(instanceId: String): Boolean =
    instanceId.length == 64 && instanceId.all { it in '0'..'9' || it in 'a'..'f' }

  fun require(instanceId: String) {
    if (!isValid(instanceId)) throw MeshFailure.invalidInstance()
  }
}
