package codes.noli.mobile.mesh.transport

import java.io.Closeable

/**
 * One dialled Mesh stream, owned by whoever holds it: on Android one end of
 * Mesh Core's AF_UNIX socketpair (`FdMeshStream`). Reads and writes block;
 * the stream carries no half-close, so it is never shut down one way only.
 */
interface MeshStream : Closeable {
  /** Bytes read into [buffer], or -1 once the stream ended. Blocks. */
  fun read(
    buffer: ByteArray,
    offset: Int,
    length: Int
  ): Int

  /** Writes every byte or throws (the stream ended). Blocks while the other side does not read. */
  fun write(
    buffer: ByteArray,
    offset: Int,
    length: Int
  )

  /**
   * Wakes every thread blocked on it: reads end, writes fail. The
   * descriptor stays allocated, so no other open can reuse its number
   * while a thread still uses it. Idempotent.
   */
  fun shutdown()

  /** Releases the descriptor, exactly once; later calls do nothing. */
  override fun close()
}

/**
 * How the transport reaches Mesh Core: the node's dials and readiness wait.
 * Each may block (a dial up to 10 s, a wait up to its timeout); the
 * transport calls them only on per-machine lane threads.
 */
interface MeshDialer {
  /** An owned stream to a paired machine. [forwarded] marks it as bridged from a port other apps can open. */
  fun dial(
    instanceId: String,
    forwarded: Boolean
  ): MeshStream

  fun waitReady(
    instanceId: String,
    timeoutMs: Int
  )

  /** Whether the linked Mesh Core has `noli_mesh_dial_forwarded`. */
  val forwardedDialAvailable: Boolean
}
