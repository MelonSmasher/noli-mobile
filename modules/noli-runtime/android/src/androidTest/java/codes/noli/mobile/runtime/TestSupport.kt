package codes.noli.mobile.runtime

import org.junit.Assert.fail
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** A [Reply] a test can block on. */
class BlockingReply : Reply {
    private val done = CountDownLatch(1)

    @Volatile private var value: Any? = null

    @Volatile var rejection: Pair<String, String>? = null
        private set

    override fun resolve(value: Any?) {
        this.value = value
        done.countDown()
    }

    override fun reject(
        code: String,
        message: String,
    ) {
        rejection = code to message
        done.countDown()
    }

    fun isDone(): Boolean = done.count == 0L

    /** Waits for the reply; returns the resolved value or fails the test on a rejection. */
    fun value(timeoutSeconds: Long = DEFAULT_TIMEOUT_SECONDS): Any? {
        awaitDone(timeoutSeconds)
        rejection?.let { (code, message) -> fail("rejected $code: $message") }
        return value
    }

    /** Waits for a rejection and returns its code. */
    fun rejectionCode(timeoutSeconds: Long = DEFAULT_TIMEOUT_SECONDS): String = rejected(timeoutSeconds).first

    /** Waits for a rejection and returns its code and message. */
    fun rejected(timeoutSeconds: Long = DEFAULT_TIMEOUT_SECONDS): Pair<String, String> {
        awaitDone(timeoutSeconds)
        return checkNotNull(rejection) { "resolved with $value, expected a rejection" }
    }

    private fun awaitDone(timeoutSeconds: Long) {
        if (!done.await(timeoutSeconds, TimeUnit.SECONDS)) fail("no reply within $timeoutSeconds s")
    }

    companion object {
        const val DEFAULT_TIMEOUT_SECONDS = 60L
    }
}

/**
 * Wraps the Keystore protector and records every secret that crosses it:
 * data keys (wrap input, unwrap output), wrapped keys and generations.
 */
class SpyProtector(
    private val delegate: KeyProtector,
) : KeyProtector {
    val dataKeys: MutableList<ByteArray> = Collections.synchronizedList(ArrayList())
    val wrappedKeys: MutableList<ByteArray> = Collections.synchronizedList(ArrayList())
    val generations: MutableSet<String> = Collections.synchronizedSet(LinkedHashSet())

    override fun wrap(
        generation: String,
        dataKey: ByteArray,
    ): ByteArray {
        generations += generation
        dataKeys += dataKey.copyOf()
        return delegate.wrap(generation, dataKey).also { wrappedKeys += it.copyOf() }
    }

    override fun unwrap(
        generation: String,
        wrapped: ByteArray,
    ): ByteArray {
        generations += generation
        wrappedKeys += wrapped.copyOf()
        return delegate.unwrap(generation, wrapped).also { dataKeys += it.copyOf() }
    }

    override fun count(except: String): Int = delegate.count(except)

    override fun prune(keep: String): Int = delegate.prune(keep)
}

/** Calls [action] with a fresh reply and returns the resolved value (fails the test on a rejection). */
fun NoliMeshRuntime.View.call(action: NoliMeshRuntime.View.(Reply) -> Unit): Any? =
    BlockingReply().also { action(it) }.value()

@Suppress("UNCHECKED_CAST")
fun Any?.asMap(): Map<String, Any?> = this as Map<String, Any?>

/** Calls [action] with a fresh reply and returns the resolved value (fails the test on a rejection). */
fun ClientView.await(action: ClientView.(Reply) -> Unit): Any? = BlockingReply().also { action(it) }.value()
