import ExpoModulesCore

/// The JavaScript view of `MeshRuntime.shared` (`apps/mobile/modules/noli-mesh/src/native.ts`).
/// Each JavaScript runtime gets its own instance; the node and the listeners
/// belong to the process. Values crossing here are status, pairing and
/// exchange JSON, ports, counters and error codes: never key, identity or
/// descriptor material. An exchange answer is what the machine sent, and a
/// session grant carries its bearer token, which JavaScript keeps in memory
/// only (`.noli-port/PORT-PLAN.md` §5.2).
public final class NoliMeshModule: Module {
    private let runtime = MeshRuntime.shared
    private var view = 0

    // Expo's module builder takes every JavaScript function in this one body.
    // swiftlint:disable:next function_body_length
    public func definition() -> ModuleDefinition {
        Name("NoliMesh")

        // `networkChanged`: a network change reported to the node; this
        // JavaScript runtime wakes its machines waiting for a retry.
        // `machineChanged`: a listener stopped forwarding on its own (the
        // machine denied this phone, or answered a session without the guard).
        // `lifecycle`: the app went to the background (every listener refuses),
        // or came back (the node resumed and every listener was bound again).
        // A detached view stops getting them.
        Events("networkChanged", "machineChanged", "lifecycle")

        OnCreate {
            self.view = self.runtime.attach()
            self.runtime.observeNetwork(view: self.view) { [weak self] in
                self?.sendEvent("networkChanged", [:])
            }
            self.runtime.observeMachines(view: self.view) { [weak self] event in
                var body = Self.encode(event.listener)
                body["reason"] = event.reason
                self?.sendEvent("machineChanged", body)
            }
            self.runtime.observeLifecycleEvents(view: self.view) { [weak self] event in
                self?.sendEvent("lifecycle", Self.encode(event))
            }
            // From attach on, as Android does: what the app does before the node opens or a
            // listener exists is not missed.
            let runtime = self.runtime
            Task { @MainActor in runtime.observeLifecycle() }
        }

        OnDestroy {
            self.runtime.detach(self.view)
        }

        // Every function that waits settles a promise off the JavaScript
        // thread; none is a Swift `async` body. Expo's async body holds the
        // app context strongly until it returns and its result has been
        // converted on the JavaScript thread. A reload during that window
        // left the old context, and so this module, alive: OnDestroy never ran
        // and the view stayed attached. A promise holds the context weakly.
        AsyncFunction("start") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                let info = try await runtime.start()
                return [
                    "abiVersion": Int(info.abiVersion),
                    "opens": info.opens,
                    "opened": info.opened,
                    "forwardedDial": info.forwardedDial
                ]
            }
        }

        AsyncFunction("enable") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.enable()
                return nil
            }
        }

        AsyncFunction("login") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.login()
                return nil
            }
        }

        AsyncFunction("disconnect") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.disconnect()
                return nil
            }
        }

        // May wait for as long as the status does not change; the waiter holds
        // only the promise, which holds the context weakly (see start).
        AsyncFunction("nextStatus") { (afterSeq: String, promise: Promise) in
            guard let after = UInt64(afterSeq), String(after) == afterSeq else {
                promise.reject(Self.exception(MeshFailure(
                    code: "invalid_argument",
                    message: "afterSeq must be a decimal u64 string."
                )))
                return
            }
            self.runtime.nextStatus(after: after, view: self.view) { result in
                switch result {
                case .success(let snapshot):
                    promise.resolve(["seq": String(snapshot.seq), "json": snapshot.json])
                case .failure(let failure):
                    promise.reject(Self.exception(failure))
                }
            }
        }

        AsyncFunction("diagnostics") { () -> [String: Any?] in
            Self.encode(self.runtime.diagnostics())
        }

        AsyncFunction("discover") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.discover()
                return nil
            }
        }

        AsyncFunction("pairStart") { (peerId: String, promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) { try await runtime.pairStart(peerId: peerId) }
        }

        AsyncFunction("pairConfirm") { (requestId: String, promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.pairConfirm(requestId: requestId)
                return nil
            }
        }

        AsyncFunction("pairCancel") { (requestId: String, promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.pairCancel(requestId: requestId)
                return nil
            }
        }

        // Node lifecycle: forget a server, log out and reset, acknowledge a
        // state reset, discard unreadable state. Status-only results.
        AsyncFunction("forget") { (instanceId: String, promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.forget(instanceId: instanceId)
                return nil
            }
        }

        AsyncFunction("reset") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.reset()
                return nil
            }
        }

        AsyncFunction("acknowledgeStateReset") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.acknowledgeStateReset()
                return nil
            }
        }

        AsyncFunction("status") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) { try await runtime.currentStatus() }
        }

        AsyncFunction("discardProtectedState") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                try await runtime.discardProtectedState()
                return nil
            }
        }

        // Loopback listeners: one per paired machine, bound once per process.
        AsyncFunction("bindListener") { (instanceId: String, promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) { Self.encode(try await runtime.bindListener(instanceId)) }
        }

        AsyncFunction("setForwarding") { (instanceId: String, forwarding: Bool) throws -> [String: Any] in
            try Self.checked { Self.encode(try self.runtime.setForwarding(instanceId, forwarding)) }
        }

        AsyncFunction("listeners") { () -> [[String: Any]] in
            self.runtime.listeners().map(Self.encode)
        }

        AsyncFunction("lifecycle") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                // Observed before it answers: an app already in the background never reads foreground.
                await MainActor.run { runtime.observeLifecycle() }
                return Self.encode(runtime.currentLifecycle())
            }
        }

        // On the machine's own lane thread; ends `cancelled` when the app went
        // to the background meanwhile.
        AsyncFunction("waitReady") { (instanceId: String, timeoutMs: Int, promise: Promise) in
            let timeout = UInt32(clamping: max(0, timeoutMs))
            self.runtime.waitReady(instanceId, timeoutMs: timeout) { result in
                switch result {
                case .success: promise.resolve()
                case .failure(let failure): promise.reject(Self.exception(failure))
                }
            }
        }

        // One allowed request over an unforwarded dial (MeshExchangeRequest.allowed).
        AsyncFunction("exchange") { (instanceId: String, method: String, path: String, body: String?, promise: Promise) in
            self.runtime.exchange(instanceId, method: method, path: path, body: body) { result in
                switch result {
                case .success(let response): promise.resolve(["status": response.status, "body": response.body])
                case .failure(let failure): promise.reject(Self.exception(failure))
                }
            }
        }
    }

    private static func encode(_ value: MeshRuntime.Diagnostics) -> [String: Any?] {
        [
            "opens": value.opens,
            "open": value.open,
            "waiters": value.waiters,
            "statusSeq": String(value.statusSeq),
            "lifecycle": value.lifecycle,
            "networkReports": value.networkReports,
            "lastNetworkError": value.lastNetworkError,
            "network": value.network,
            "openFds": value.openFds,
            "moduleInstances": value.moduleInstances,
            "liveModules": value.liveModules,
            "listeners": value.listeners,
            "forwarding": value.forwarding,
            "epoch": String(value.epoch)
        ]
    }

    private static func encode(_ listener: MeshListenerInfo) -> [String: Any] {
        var body: [String: Any] = [
            "instanceId": listener.instanceId,
            "port": Int(listener.port),
            "mode": listener.mode.rawValue
        ]
        if let previous = listener.previousPort { body["previousPort"] = Int(previous) }
        return body
    }

    private static func encode(_ event: MeshRuntime.LifecycleEvent) -> [String: Any] {
        [
            "phase": event.phase,
            "epoch": String(event.epoch),
            "listeners": event.listeners.map(encode)
        ]
    }

    private static func checked<T>(_ body: () throws -> T) throws -> T {
        do {
            return try body()
        } catch let failure as MeshFailure {
            throw exception(failure)
        }
    }

    /// Runs `body` on Swift's pool and settles `promise` with its result
    /// (nil resolves null) or the failure's code. The promise holds the app
    /// context weakly, so a call in flight never keeps a destroyed JavaScript
    /// runtime's context, and its modules, alive.
    private static func settle(_ promise: Promise, _ body: @escaping () async throws -> Any?) {
        Task {
            do {
                promise.resolve(try await body())
            } catch let failure as MeshFailure {
                promise.reject(exception(failure))
            } catch {
                promise.reject(error)
            }
        }
    }

    private static func exception(_ failure: MeshFailure) -> Exception {
        Exception(name: "MeshError", description: failure.message, code: failure.code)
    }
}
