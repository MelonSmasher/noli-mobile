package codes.noli.mobile.runtime

import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * `NoliRuntime`: the JavaScript face of the process's [NoliMeshRuntime]. Each
 * JavaScript runtime gets its own instance (a view); destroying it cancels
 * its parked status requests and client calls and detaches its client
 * consumer, but never closes the node or the client. Mesh Core calls run on
 * the runtime's worker and client calls in the client's coroutines, never on
 * the JavaScript or UI thread; every function settles its promise later.
 */
class NoliRuntimeModule : Module() {
    @Volatile
    private var view: NoliMeshRuntime.View? = null

    private fun view(): NoliMeshRuntime.View =
        view ?: synchronized(this) {
            view ?: run {
                val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
                NoliMeshRuntime.shared(context).attach().also { view = it }
            }
        }

    // Expo's module builder takes every JavaScript function in this one body.
    @Suppress("LongMethod")
    override fun definition() =
        ModuleDefinition {
            Name("NoliRuntime")

            // A network change reported to the node: this
            // JavaScript runtime wakes its machines waiting for a retry. A
            // destroyed view stops getting it.
            Events(NETWORK_CHANGED)

            OnCreate { view().onNetworkChanged { sendEvent(NETWORK_CHANGED, emptyMap<String, Any>()) } }

            OnDestroy { synchronized(this@NoliRuntimeModule) { view }?.destroy() }

            AsyncFunction("start") { promise: Promise -> view().start(PromiseReply(promise)) }

            AsyncFunction("enable") { promise: Promise -> view().enable(PromiseReply(promise)) }

            AsyncFunction("login") { promise: Promise -> view().login(PromiseReply(promise)) }

            AsyncFunction("disconnect") { promise: Promise -> view().disconnect(PromiseReply(promise)) }

            AsyncFunction("nextStatus") { afterSeq: String, promise: Promise ->
                view().nextStatus(afterSeq, PromiseReply(promise))
            }

            AsyncFunction("diagnostics") { promise: Promise -> view().diagnostics(PromiseReply(promise)) }

            AsyncFunction("discover") { promise: Promise -> view().pairing.discover(PromiseReply(promise)) }

            AsyncFunction("pairStart") { peerId: String, promise: Promise ->
                view().pairing.start(peerId, PromiseReply(promise))
            }

            AsyncFunction("pairConfirm") { requestId: String, promise: Promise ->
                view().pairing.confirm(requestId, PromiseReply(promise))
            }

            AsyncFunction("pairCancel") { requestId: String, promise: Promise ->
                view().pairing.cancel(requestId, PromiseReply(promise))
            }

            AsyncFunction("forget") { instanceId: String, promise: Promise ->
                view().node.forget(instanceId, PromiseReply(promise))
            }

            AsyncFunction("reset") { promise: Promise -> view().node.reset(PromiseReply(promise)) }

            AsyncFunction("status") { promise: Promise -> view().node.status(PromiseReply(promise)) }

            AsyncFunction("acknowledgeStateReset") { promise: Promise ->
                view().node.acknowledgeStateReset(PromiseReply(promise))
            }

            AsyncFunction("discardProtectedState") { promise: Promise ->
                view().node.discardProtectedState(PromiseReply(promise))
            }

            AsyncFunction("machines") { promise: Promise -> view().client.machines(PromiseReply(promise)) }

            AsyncFunction("nextMachines") { after: String, promise: Promise ->
                view().client.nextMachines(after, PromiseReply(promise))
            }

            AsyncFunction("call") { machineId: String, call: String, promise: Promise ->
                view().client.call(machineId, call, PromiseReply(promise))
            }

            AsyncFunction("reconnect") { machineId: String, promise: Promise ->
                view().client.journal.reconnect(machineId, PromiseReply(promise))
            }

            AsyncFunction("wake") { machineId: String, promise: Promise ->
                view().client.journal.wake(machineId, PromiseReply(promise))
            }

            // A journaled mutation: admit allocates it without
            // sending, dispatch sends it, operationStatus settles it after a
            // restart and never sends it.
            AsyncFunction("admit") { machineId: String, call: String, promise: Promise ->
                view().client.journal.admit(machineId, call, PromiseReply(promise))
            }

            AsyncFunction("dispatch") { operation: String, call: String, promise: Promise ->
                view().client.journal.dispatch(operation, call, PromiseReply(promise))
            }

            AsyncFunction("operationStatus") { operation: String, promise: Promise ->
                view().client.journal.operationStatus(operation, PromiseReply(promise))
            }

            AsyncFunction("openStream") { machineId: String, request: String, from: String?, promise: Promise ->
                view().client.openStream(machineId, request, from, PromiseReply(promise))
            }

            AsyncFunction("closeStream") { machineId: String, streamId: String, promise: Promise ->
                view().client.closeStream(machineId, streamId, PromiseReply(promise))
            }

            AsyncFunction("nextBatch") { applied: String, promise: Promise ->
                view().client.nextBatch(applied, PromiseReply(promise))
            }
        }

    private class PromiseReply(
        private val promise: Promise,
    ) : Reply {
        override fun resolve(value: Any?) = promise.resolve(value)

        override fun reject(
            code: String,
            message: String,
        ) = promise.reject(code, message, null)
    }

    private companion object {
        const val NETWORK_CHANGED = "networkChanged"
    }
}
