package codes.noli.mobile.mesh

import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * `NoliMesh`: the JavaScript face of the process's [NoliMeshRuntime]. Each
 * JavaScript runtime gets its own instance (a view); destroying it cancels
 * its parked status requests and drops its event listeners, but never
 * closes the node or a listener. Mesh Core calls run on the runtime's worker
 * or a machine's lane thread, never on the JavaScript or UI thread.
 */
class NoliMeshModule : Module() {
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
      Name("NoliMesh")

      // `networkChanged`: a network change reported to the node.
      // `machineChanged`: a listener stopped forwarding on its own.
      // `lifecycle`: the app went to the background (every listener
      // refuses) or came back (the node resumed). A destroyed view
      // stops getting them.
      Events(NETWORK_CHANGED, MACHINE_CHANGED, LIFECYCLE)

      OnCreate {
        val current = view()
        current.onNetworkChanged { sendEvent(NETWORK_CHANGED, emptyMap<String, Any>()) }
        current.onMachineChanged { event ->
          sendEvent(MACHINE_CHANGED, NoliMeshRuntime.machineValue(event))
        }
        current.onLifecycle { event ->
          sendEvent(LIFECYCLE, NoliMeshRuntime.lifecycleValue(event))
        }
      }

      OnDestroy { synchronized(this@NoliMeshModule) { view }?.destroy() }

      AsyncFunction("start") { promise: Promise -> view().start(PromiseReply(promise)) }

      AsyncFunction("enable") { promise: Promise -> view().enable(PromiseReply(promise)) }

      AsyncFunction("login") { promise: Promise -> view().login(PromiseReply(promise)) }

      AsyncFunction("disconnect") { promise: Promise ->
        view().disconnect(PromiseReply(promise))
      }

      AsyncFunction("nextStatus") { afterSeq: String, promise: Promise ->
        view().nextStatus(afterSeq, PromiseReply(promise))
      }

      AsyncFunction("diagnostics") { promise: Promise ->
        view().diagnostics(PromiseReply(promise))
      }

      AsyncFunction("discover") { promise: Promise ->
        view().pairing.discover(PromiseReply(promise))
      }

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

      AsyncFunction("status") { promise: Promise ->
        view().node.status(PromiseReply(promise))
      }

      AsyncFunction("acknowledgeStateReset") { promise: Promise ->
        view().node.acknowledgeStateReset(PromiseReply(promise))
      }

      AsyncFunction("discardProtectedState") { promise: Promise ->
        view().node.discardProtectedState(PromiseReply(promise))
      }

      AsyncFunction("bindListener") { instanceId: String, promise: Promise ->
        view().machines.bindListener(instanceId, PromiseReply(promise))
      }

      AsyncFunction("setForwarding") {
          instanceId: String,
          forwarding: Boolean,
          promise: Promise
        ->
        view().machines.setForwarding(instanceId, forwarding, PromiseReply(promise))
      }

      AsyncFunction("listeners") { promise: Promise ->
        view().machines.listeners(PromiseReply(promise))
      }

      AsyncFunction("lifecycle") { promise: Promise ->
        view().machines.lifecycle(PromiseReply(promise))
      }

      AsyncFunction("waitReady") { instanceId: String, timeoutMs: Int, promise: Promise ->
        view().machines.waitReady(instanceId, timeoutMs, PromiseReply(promise))
      }

      AsyncFunction("exchange") {
          instanceId: String,
          method: String,
          path: String,
          body: String?,
          promise: Promise
        ->
        view().machines.exchange(instanceId, method, path, body, PromiseReply(promise))
      }
    }

  private class PromiseReply(
    private val promise: Promise
  ) : Reply {
    override fun resolve(value: Any?) = promise.resolve(value)

    override fun reject(
      code: String,
      message: String
    ) = promise.reject(code, message, null)
  }

  private companion object {
    const val NETWORK_CHANGED = "networkChanged"
    const val MACHINE_CHANGED = "machineChanged"
    const val LIFECYCLE = "lifecycle"
  }
}
