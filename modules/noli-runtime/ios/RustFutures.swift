import Foundation
import NoliClientMobileFFI

/// Facade calls whose Rust future ends when the Swift task is cancelled.
///
/// The published UniFFI 0.32.2 Swift binding awaits a Rust future with
/// `withUnsafeContinuation` and no cancellation handler, and frees it only
/// once it is ready: cancelling the Swift task leaves the task, the
/// continuation entry and the Rust future alive until the reply arrives, so
/// every reload during a slow call would leave one more orphaned wait. These
/// helpers drive the same exported scaffolding (`uniffi_noli_client_mobile_*`,
/// `ffi_noli_client_mobile_rust_future_*_rust_buffer`) with the same
/// protocol, plus a cancellation handler that calls
/// `rust_future_cancel`: Rust then wakes the pending poll, `complete`
/// reports `CALL_CANCELLED`, and the future is freed at once.
///
/// Cancelling only drops the outer wait. A command the facade has admitted
/// keeps running inside the facade (`NoliClient::run`), so its effects are
/// not undone; only its result is discarded.
///
/// The binding contract this relies on is UniFFI 0.32.2 (pinned with the
/// facade release in client-mobile.lock.json): the symbols are checked at
/// link time, and the facade's API checksums at its first call.
enum RustFutures {
    /// Rust futures created here and not yet freed (tests).
    static var live: Int { state.withLock { $0.live } }
    /// Polls waiting for Rust to call back (tests).
    static var pendingPolls: Int { state.withLock { $0.continuations.count } }

    static func call(_ client: NoliClient, machineId: String, call: String) async throws -> String {
        let handle = client.uniffiCloneHandle()
        let buffer = try await run {
            uniffi_noli_client_mobile_fn_method_noliclient_call(handle, lower(machineId), lower(call))
        }
        return liftString(buffer)
    }

    static func dispatch(_ client: NoliClient, operation: String, call: String) async throws -> String {
        let handle = client.uniffiCloneHandle()
        let buffer = try await run {
            uniffi_noli_client_mobile_fn_method_noliclient_dispatch(handle, lower(operation), lower(call))
        }
        return liftString(buffer)
    }

    static func operationStatus(_ client: NoliClient, operation: String) async throws -> String {
        let handle = client.uniffiCloneHandle()
        let buffer = try await run {
            uniffi_noli_client_mobile_fn_method_noliclient_operation_status(handle, lower(operation))
        }
        return liftString(buffer)
    }

    static func nextBatch(_ client: NoliClient, consumer: String, applied: String) async throws -> String? {
        let handle = client.uniffiCloneHandle()
        let buffer = try await run {
            uniffi_noli_client_mobile_fn_method_noliclient_next_batch(handle, lower(consumer), lower(applied))
        }
        return try liftOptionalString(buffer)
    }

    static func nextMachines(_ client: NoliClient, after: String) async throws -> String? {
        let handle = client.uniffiCloneHandle()
        let buffer = try await run {
            uniffi_noli_client_mobile_fn_method_noliclient_next_machines(handle, lower(after))
        }
        return try liftOptionalString(buffer)
    }

    // MARK: - Future protocol

    private struct State {
        var live = 0
        var nextHandle: UInt64 = 0
        var continuations: [UInt64: UnsafeContinuation<Int8, Never>] = [:]
    }

    private static let state = Locked(State())
    private static let pollReady: Int8 = 0
    private static let callSuccess: Int8 = 0
    private static let callError: Int8 = 1
    private static let callCancelled: Int8 = 3

    /// Called by Rust when a polled future can make progress (or was cancelled).
    private static let wake: UniffiRustFutureContinuationCallback = { data, poll in
        RustFutures.state.withLock { $0.continuations.removeValue(forKey: data) }?.resume(returning: poll)
    }

    private static func run(_ start: () -> UInt64) async throws -> RustBuffer {
        let future = start()
        state.withLock { $0.live += 1 }
        defer {
            ffi_noli_client_mobile_rust_future_free_rust_buffer(future)
            state.withLock { $0.live -= 1 }
        }
        return try await withTaskCancellationHandler {
            while await poll(future) != pollReady {}
            var status = RustCallStatus()
            let buffer = ffi_noli_client_mobile_rust_future_complete_rust_buffer(future, &status)
            switch status.code {
            case callSuccess:
                return buffer
            case callError:
                throw try FfiConverterTypeNoliClientError_lift(status.errorBuf)
            case callCancelled:
                throw CancellationError()
            default:
                let message = liftString(status.errorBuf)
                throw MeshFailure(code: "internal", message: "The Rust client failed: \(message)")
            }
        } onCancel: {
            // Safe from any thread while the future exists (it is freed only
            // after the operation above returns). Rust wakes a pending poll.
            ffi_noli_client_mobile_rust_future_cancel_rust_buffer(future)
        }
    }

    private static func poll(_ future: UInt64) async -> Int8 {
        await withUnsafeContinuation { continuation in
            let handle = state.withLock { state in
                state.nextHandle += 1
                state.continuations[state.nextHandle] = continuation
                return state.nextHandle
            }
            ffi_noli_client_mobile_rust_future_poll_rust_buffer(future, wake, handle)
        }
    }

    // MARK: - Values

    private static func lower(_ text: String) -> RustBuffer {
        var bytes = Array(text.utf8)
        return bytes.withUnsafeMutableBufferPointer { pointer in
            var status = RustCallStatus()
            let foreign = ForeignBytes(len: Int32(pointer.count), data: pointer.baseAddress)
            return ffi_noli_client_mobile_rustbuffer_from_bytes(foreign, &status)
        }
    }

    private static func take(_ buffer: RustBuffer) -> [UInt8] {
        defer {
            var status = RustCallStatus()
            ffi_noli_client_mobile_rustbuffer_free(buffer, &status)
        }
        guard let data = buffer.data, buffer.len > 0 else { return [] }
        return Array(UnsafeBufferPointer(start: data, count: Int(buffer.len)))
    }

    private static func liftString(_ buffer: RustBuffer) -> String {
        String(bytes: take(buffer), encoding: .utf8) ?? ""
    }

    /// UniFFI's `Option<String>`: a tag byte, then a big-endian i32 length and UTF-8.
    private static func liftOptionalString(_ buffer: RustBuffer) throws -> String? {
        let bytes = take(buffer)
        guard let tag = bytes.first else { throw malformed }
        if tag == 0 { return nil }
        guard tag == 1, bytes.count >= 5 else { throw malformed }
        let length = bytes[1...4].reduce(0) { ($0 << 8) | Int($1) }
        guard bytes.count == 5 + length else { throw malformed }
        guard let text = String(bytes: bytes[5...], encoding: .utf8) else { throw malformed }
        return text
    }

    private static let malformed = MeshFailure(code: "internal", message: "The Rust client returned a malformed value.")
}

/// A value behind a lock.
final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(_ value: Value) {
        self.value = value
    }

    func withLock<T>(_ body: (inout Value) throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body(&value)
    }
}
