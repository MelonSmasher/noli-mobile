import Foundation
import NoliMesh

/// A failed Mesh Core call: the C ABI's `NOLI_MESH_E_*` code, or one of the
/// module's own codes, with the core's static message. Codes are the strings
/// JavaScript sees (`modules/noli-runtime/src/errors.ts`).
struct MeshFailure: Error, Equatable {
    let code: String
    let message: String

    static let notStarted = MeshFailure(code: "not_started", message: "The mesh runtime has not started.")
    static let tooManyWaiters = MeshFailure(
        code: "too_many_waiters",
        message: "Too many status requests are waiting."
    )
    static let cancelled = MeshFailure(code: "cancelled", message: "The JavaScript runtime that asked has gone.")

    /// A Rust client facade failure: `message` is its UiError JSON, verbatim.
    static func client(_ error: Error) -> MeshFailure {
        if case NoliClientError.Ui(let json) = error {
            return MeshFailure(code: "client_error", message: json)
        }
        return MeshFailure(code: "internal", message: "The Noli client failed unexpectedly.")
    }

    static func abiMismatch(_ linked: UInt32) -> MeshFailure {
        MeshFailure(
            code: "abi_mismatch",
            message: "Mesh Core mobile_c_abi \(linked) is linked; this app needs \(MeshCore.abiVersion)."
        )
    }

    private static let codeNames: [Int32: String] = [
        NOLI_MESH_E_INVALID_ARGUMENT: "invalid_argument",
        NOLI_MESH_E_HANDLE: "handle",
        NOLI_MESH_E_BUSY: "busy",
        NOLI_MESH_E_STATE: "state",
        NOLI_MESH_E_NOT_PAIRED: "not_paired",
        NOLI_MESH_E_UNAVAILABLE: "unavailable",
        NOLI_MESH_E_UNSUPPORTED: "unsupported",
        NOLI_MESH_E_STORAGE: "storage",
        NOLI_MESH_E_INTERNAL: "internal",
        NOLI_MESH_E_KEY_LOCKED: "key_locked",
        NOLI_MESH_E_KEY_UNAVAILABLE: "key_unavailable",
        NOLI_MESH_E_STATE_UNREADABLE: "state_unreadable",
        NOLI_MESH_E_RESET_INCOMPLETE: "reset_incomplete",
        NOLI_MESH_E_DENIED: "denied"
    ]

    /// The code string for a negative `NOLI_MESH_E_*` value; unknown codes are `internal`.
    static func codeName(_ status: Int32) -> String {
        codeNames[status] ?? "internal"
    }
}

/// Thin, blocking wrappers over `noli_mesh.h`. Every call except
/// `linkedAbiVersion` may block on disk, the node or the network: callers run
/// them on the runtime's worker or status thread, never the main or
/// JavaScript thread.
enum MeshCore {
    /// The `mobile_c_abi` this module is written against.
    static let abiVersion: UInt32 = 1
    private static let errorCapacity = 256

    static var linkedAbiVersion: UInt32 { noli_mesh_abi_version() }

    /// Runs `body` with a message buffer and turns a negative status into a `MeshFailure`.
    @discardableResult
    static func call(_ body: (UnsafeMutablePointer<CChar>, Int) -> Int32) throws -> Int32 {
        var buffer = [CChar](repeating: 0, count: errorCapacity)
        let status = buffer.withUnsafeMutableBufferPointer { body($0.baseAddress!, $0.count) }
        guard status >= 0 else {
            let message = buffer.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
            throw MeshFailure(code: MeshFailure.codeName(status), message: message)
        }
        return status
    }

    static func open(stateDirectory: String, name: String, protector: KeyProtectorBridge) throws -> UInt64 {
        var handle: noli_mesh_handle = 0
        try withUnsafePointer(to: protector.table) { table in
            try call { noli_mesh_open(stateDirectory, name, table, &handle, $0, $1) }
        }
        return handle
    }

    static func close(_ handle: UInt64) throws {
        try call { noli_mesh_close(handle, $0, $1) }
    }

    static func enable(_ handle: UInt64) throws {
        try call { noli_mesh_enable(handle, $0, $1) }
    }

    static func login(_ handle: UInt64) throws {
        try call { noli_mesh_login(handle, $0, $1) }
    }

    static func disconnect(_ handle: UInt64) throws {
        try call { noli_mesh_disconnect(handle, $0, $1) }
    }

    static func setNetwork(_ handle: UInt64, json: String) throws {
        try call { noli_mesh_set_network(handle, json, $0, $1) }
    }

    static func suspend(_ handle: UInt64, timeoutMs: UInt32) throws {
        try call { noli_mesh_suspend(handle, timeoutMs, $0, $1) }
    }

    static func resume(_ handle: UInt64) throws {
        try call { noli_mesh_resume(handle, $0, $1) }
    }

    static func status(_ handle: UInt64) throws -> String {
        var json: UnsafeMutablePointer<CChar>?
        try call { noli_mesh_status(handle, &json, $0, $1) }
        return take(json)
    }

    /// Blocks until the status differs from snapshot `after` (forever, or until the handle closes).
    static func statusWait(_ handle: UInt64, after: UInt64) throws -> (seq: UInt64, json: String) {
        var seq: UInt64 = 0
        var json: UnsafeMutablePointer<CChar>?
        try call { noli_mesh_status_wait(handle, after, NOLI_MESH_WAIT_FOREVER, &seq, &json, $0, $1) }
        return (seq, take(json))
    }

    /// Probes tailnet peers once (bounded to 8 s); results appear in status `peers`.
    static func discover(_ handle: UInt64) throws {
        try call { noli_mesh_discover(handle, $0, $1) }
    }

    /// Starts outgoing pairing with a discovered peer; returns the pairing JSON.
    static func pairStart(_ handle: UInt64, peerId: String) throws -> String {
        var json: UnsafeMutablePointer<CChar>?
        try call { noli_mesh_pair_start(handle, peerId, &json, $0, $1) }
        return take(json)
    }

    static func pairConfirm(_ handle: UInt64, requestId: String) throws {
        try call { noli_mesh_pair_confirm(handle, requestId, $0, $1) }
    }

    static func pairCancel(_ handle: UInt64, requestId: String) throws {
        try call { noli_mesh_pair_cancel(handle, requestId, $0, $1) }
    }

    /// Removes the pin of a paired server and closes every stream to it. Its grant stays on the server.
    static func forget(_ handle: UInt64, instanceId: String) throws {
        try call { noli_mesh_forget(handle, instanceId, $0, $1) }
    }

    /// Log out and reset: a new identity, no pairings, no enrolment (`noli_mesh_reset`).
    static func reset(_ handle: UInt64) throws {
        try call { noli_mesh_reset(handle, $0, $1) }
    }

    /// Clears status `state_reset` once the user was told this phone has a new identity.
    static func acknowledgeStateReset(_ handle: UInt64) throws {
        try call { noli_mesh_acknowledge_state_reset(handle, $0, $1) }
    }

    /// Deletes every platform key of `protector` and the state in `stateDirectory`
    /// (recovery for `state_unreadable`); `busy` while a node has the directory open.
    static func discardProtectedState(stateDirectory: String, protector: KeyProtectorBridge) throws {
        try withUnsafePointer(to: protector.table) { table in
            try call { noli_mesh_discard_protected_state(stateDirectory, table, $0, $1) }
        }
    }

    /// Copies and releases a library-allocated string.
    private static func take(_ pointer: UnsafeMutablePointer<CChar>?) -> String {
        guard let pointer else { return "" }
        defer { noli_mesh_string_free(pointer) }
        return String(cString: pointer)
    }
}
