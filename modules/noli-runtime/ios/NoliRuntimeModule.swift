import ExpoModulesCore

/// The JavaScript view of `MeshRuntime.shared` (`modules/noli-runtime/src/native.ts`).
/// Each JavaScript runtime gets its own instance; the node and the client
/// facade belong to the process. Values crossing here are status, pairing
/// and facade JSON, counters and error codes: never key, identity or token
/// material.
public final class NoliRuntimeModule: Module {
    private let runtime = MeshRuntime.shared
    private var view = 0

    // Expo's module builder takes every JavaScript function in this one body.
    // swiftlint:disable:next function_body_length
    public func definition() -> ModuleDefinition {
        Name("NoliRuntime")

        // A network change reported to the node: this
        // JavaScript runtime wakes its machines waiting for a retry. A
        // detached view stops getting it.
        Events("networkChanged")

        OnCreate {
            self.view = self.runtime.attach()
            self.runtime.observeNetwork(view: self.view) { [weak self] in
                self?.sendEvent("networkChanged", [:])
            }
        }

        OnDestroy {
            self.runtime.detach(self.view)
        }

        // Every function that waits settles a promise off the JavaScript
        // thread; none is a Swift `async` body. Expo's async body holds the
        // app context strongly until it returns and its result has been
        // converted on the JavaScript thread. A reload during that window
        // left the old context, and so this module, alive: OnDestroy never ran
        // and the view stayed attached. A promise holds the
        // context weakly.
        AsyncFunction("start") { (promise: Promise) in
            let runtime = self.runtime
            Self.settle(promise) {
                let info = try await runtime.start()
                return ["abiVersion": Int(info.abiVersion), "opens": info.opens, "opened": info.opened]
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

        // Discovery, pairing and every facade call that waits: promises settled
        // off the JavaScript thread (see start).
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

        // The client facade. Failures reject `client_error` with its UiError JSON.
        AsyncFunction("machines") { () throws -> String in
            try Self.checked { try self.runtime.currentMachines() }
        }

        // Parked until the machines change; ends `cancelled` when this view goes away.
        AsyncFunction("nextMachines") { (after: String, promise: Promise) in
            self.runtime.nextMachines(after: after, view: self.view, reply: Self.reply(promise))
        }

        AsyncFunction("reconnect") { (machineId: String) throws in
            try Self.checked { try self.runtime.reconnect(machineId: machineId) }
        }

        AsyncFunction("wake") { (machineId: String) throws in
            try Self.checked { try self.runtime.wake(machineId: machineId) }
        }

        // Owned by this view: ends `cancelled` when it goes away (a command
        // already sent still runs on the server; its result is dropped).
        AsyncFunction("call") { (machineId: String, call: String, promise: Promise) in
            self.runtime.call(machineId: machineId, call: call, view: self.view, reply: Self.reply(promise))
        }

        // A mutation the app journals before sending it: `admit`
        // allocates its operation without sending anything, `dispatch` sends
        // it, `operationStatus` asks its server what became of it after a
        // restart and never sends it.
        AsyncFunction("admit") { (machineId: String, call: String) throws -> String in
            try Self.checked { try self.runtime.admit(machineId: machineId, call: call) }
        }

        AsyncFunction("dispatch") { (operation: String, call: String, promise: Promise) in
            self.runtime.dispatch(operation: operation, call: call, view: self.view, reply: Self.reply(promise))
        }

        AsyncFunction("operationStatus") { (operation: String, promise: Promise) in
            self.runtime.operationStatus(operation: operation, view: self.view, reply: Self.reply(promise))
        }

        // `from`: a committed checkpoint a durable stream resumes after, or null.
        AsyncFunction("openStream") { (machineId: String, request: String, from: String?) throws -> String in
            try Self.checked {
                try self.runtime.openStream(view: self.view, machineId: machineId, request: request, from: from)
            }
        }

        AsyncFunction("closeStream") { (machineId: String, streamId: String) throws in
            try Self.checked { try self.runtime.closeStream(view: self.view, machineId: machineId, streamId: streamId) }
        }

        // This view's next batch, parked until there is one; ends `cancelled` when this view goes away.
        AsyncFunction("nextBatch") { (applied: String, promise: Promise) in
            self.runtime.nextBatch(applied: applied, view: self.view, reply: Self.reply(promise))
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
            "client": value.client,
            "consumers": value.consumers
        ]
    }

    private static func checked<T>(_ body: () throws -> T) throws -> T {
        do {
            return try body()
        } catch let failure as MeshFailure {
            throw exception(failure)
        }
    }

    /// Settles `promise` with a string result, null, or the failure's code.
    private static func reply(_ promise: Promise) -> (Result<String?, MeshFailure>) -> Void {
        { result in
            switch result {
            case .success(let value?): promise.resolve(value)
            case .success(nil): promise.resolve()
            case .failure(let failure): promise.reject(exception(failure))
            }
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
