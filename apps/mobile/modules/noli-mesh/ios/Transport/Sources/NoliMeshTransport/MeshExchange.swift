import Foundation

/// One request the app makes and reads itself over an unforwarded dial.
///
/// An unforwarded stream carries this phone's Mesh identity: the paired
/// server may answer on it from that identity alone (noli_mesh.h). So only
/// the requests the route follower needs before a listener may forward are
/// allowed, and the check lives here, in native code:
///
/// - `POST /api/mesh/session`: the session grant;
/// - `GET` and `POST /api/mesh/update`: the server's update status and request;
/// - `GET /.well-known/noli/environment`: the server's descriptor.
public struct MeshExchangeRequest: Equatable, Sendable {
    public let method: String
    public let path: String
    public let body: String?

    public static let sessionPath = "/api/mesh/session"
    public static let updatePath = "/api/mesh/update"
    public static let descriptorPath = "/.well-known/noli/environment"

    /// Method and path pairs an exchange may use, exactly.
    public static let allowed: Set<String> = [
        "POST \(sessionPath)",
        "GET \(updatePath)",
        "POST \(updatePath)",
        "GET \(descriptorPath)"
    ]

    /// Larger bodies are refused before anything is dialled.
    public static let maxBodyBytes = 16 * 1024

    public init(method: String, path: String, body: String?) throws {
        guard Self.allowed.contains("\(method) \(path)") else { throw MeshFailure.notAllowed }
        if let body {
            guard method == "POST" else {
                throw MeshFailure(code: "invalid_argument", message: "Only a POST exchange carries a body.")
            }
            guard body.utf8.count <= Self.maxBodyBytes else {
                throw MeshFailure(code: "invalid_argument", message: "The exchange body is too large.")
            }
        }
        self.method = method
        self.path = path
        self.body = body
    }

    public var isSession: Bool { method == "POST" && path == Self.sessionPath }

    /// The request bytes: HTTP/1.1 with `Connection: close`. The stream is
    /// never half-closed after it, because a Mesh stream carries no
    /// half-close: a shutdown would end the whole stream.
    public var encoded: [UInt8] {
        let payload = Array((body ?? "").utf8)
        var head = "\(method) \(path) HTTP/1.1\r\n"
        head += "Host: mesh.invalid\r\n"
        head += "Accept: application/json\r\n"
        head += "Content-Length: \(payload.count)\r\n"
        if body != nil { head += "Content-Type: application/json\r\n" }
        head += "Connection: close\r\n\r\n"
        return Array(head.utf8) + payload
    }
}

public struct MeshExchangeResponse: Equatable, Sendable {
    public let status: Int
    public let body: String

    public init(status: Int, body: String) {
        self.status = status
        self.body = body
    }
}

public struct MeshExchangeLimits: Sendable {
    /// The whole answer: status line, headers and body.
    public var responseBytes: Int
    /// From the first byte written until the answer is complete.
    public var timeoutMs: Int

    public init(responseBytes: Int = 256 * 1024, timeoutMs: Int = 15000) {
        self.responseBytes = responseBytes
        self.timeoutMs = timeoutMs
    }
}

/// HTTP/1.1 over a dialled descriptor: write the request, read one answer.
public enum MeshExchange {
    static let chunk = 32 * 1024
    static let pollSliceMs: Int32 = 100

    /// Sends `request` and reads the answer within `limits`. Polls in short
    /// slices so `isCancelled` (the app went to the background) ends it
    /// promptly. The caller still owns and closes `descriptor`.
    public static func perform(
        descriptor: MeshDescriptor,
        request: MeshExchangeRequest,
        limits: MeshExchangeLimits = MeshExchangeLimits(),
        isCancelled: () -> Bool = { false }
    ) throws -> MeshExchangeResponse {
        guard descriptor.setNonBlocking() else { throw MeshFailure.protocolError("The Mesh stream is closed.") }
        let deadline = DispatchTime.now().uptimeNanoseconds + UInt64(max(0, limits.timeoutMs)) * 1_000_000
        return try withoutActuallyEscaping(isCancelled) { check in
            let io = BoundedIO(fd: descriptor.value, deadline: deadline, isCancelled: check)
            try io.writeAll(request.encoded)
            var parser = HTTPResponseParser(limit: limits.responseBytes)
            var buffer = [UInt8](repeating: 0, count: chunk)
            while true {
                let count = try io.read(into: &buffer)
                if count == 0 { return try parser.finish() }
                if let response = try parser.feed(buffer[0..<count]) { return response }
            }
        }
    }
}

/// Non-blocking reads and writes on one descriptor, bounded by a deadline
/// and a cancellation check between short polls.
private struct BoundedIO {
    let fd: Int32
    let deadline: UInt64
    let isCancelled: () -> Bool

    /// Waits until `events` are ready, the deadline passes or the call is cancelled.
    func wait(_ events: Int16) throws {
        while true {
            if isCancelled() { throw MeshFailure.cancelled }
            let now = DispatchTime.now().uptimeNanoseconds
            guard now < deadline else { throw MeshFailure.timedOut }
            let left = Int32(min(UInt64(MeshExchange.pollSliceMs), (deadline - now) / 1_000_000 + 1))
            var entry = pollfd(fd: fd, events: events, revents: 0)
            let ready = poll(&entry, 1, left)
            if ready > 0 { return }
            if ready < 0 && errno != EINTR && errno != EAGAIN {
                throw MeshFailure.protocolError("The Mesh stream failed.")
            }
        }
    }

    func writeAll(_ bytes: [UInt8]) throws {
        var written = 0
        while written < bytes.count {
            if isCancelled() { throw MeshFailure.cancelled }
            let count = Posix.write(fd, bytes, from: written)
            if count > 0 {
                written += count
            } else if count < 0 && (errno == EAGAIN || errno == EINTR) {
                try wait(Int16(POLLOUT))
            } else {
                throw MeshFailure.protocolError("The paired machine closed the Mesh stream.")
            }
        }
    }

    /// Bytes read into `buffer`, or 0 at the end of the stream.
    func read(into buffer: inout [UInt8]) throws -> Int {
        while true {
            if isCancelled() { throw MeshFailure.cancelled }
            let count = Posix.read(fd, into: &buffer)
            if count >= 0 { return count }
            guard errno == EAGAIN || errno == EINTR else {
                throw MeshFailure.protocolError("The paired machine closed the Mesh stream.")
            }
            try wait(Int16(POLLIN))
        }
    }
}

/// `read(2)` and `write(2)` on byte arrays, without unwrapping buffer pointers.
enum Posix {
    /// `write(2)` of `bytes[from...]`; -1 with `errno` set on failure.
    static func write(_ fd: Int32, _ bytes: [UInt8], from offset: Int) -> Int {
        bytes.withUnsafeBytes { raw in
            guard let base = raw.baseAddress, offset < raw.count else { return 0 }
            return Darwin.write(fd, base.advanced(by: offset), raw.count - offset)
        }
    }

    /// `read(2)` into the whole of `buffer`; -1 with `errno` set on failure.
    static func read(_ fd: Int32, into buffer: inout [UInt8]) -> Int {
        buffer.withUnsafeMutableBytes { raw in
            guard let base = raw.baseAddress else { return -1 }
            return Darwin.read(fd, base, raw.count)
        }
    }
}

/// An incremental HTTP/1.1 response reader: Content-Length, chunked, or
/// close-delimited bodies, informational answers skipped, and a hard cap on
/// everything it buffers.
struct HTTPResponseParser {
    let limit: Int
    private var data: [UInt8] = []

    init(limit: Int) {
        self.limit = limit
    }

    private struct Head {
        let status: Int
        let bodyStart: Int
        let contentLength: Int?
        let chunked: Bool
    }

    /// Adds bytes; returns the response once it is complete.
    mutating func feed(_ bytes: ArraySlice<UInt8>) throws -> MeshExchangeResponse? {
        data.append(contentsOf: bytes)
        guard data.count <= limit else { throw MeshFailure.tooLarge }
        return try parse(atEOF: false)
    }

    /// The stream ended: the response as it stands, if it is complete.
    func finish() throws -> MeshExchangeResponse {
        guard let response = try parse(atEOF: true) else {
            throw MeshFailure.protocolError("The paired machine closed the Mesh stream before answering.")
        }
        return response
    }

    private func parse(atEOF: Bool) throws -> MeshExchangeResponse? {
        var start = 0
        while true {
            guard let head = try Self.head(data, from: start, atEOF: atEOF) else { return nil }
            // 1xx answers (other than a protocol switch, which no allowed path asks for) precede the real one.
            guard head.status >= 200 else {
                if head.status == 101 { throw MeshFailure.protocolError("The paired machine switched protocols.") }
                start = head.bodyStart
                continue
            }
            guard let body = try body(of: head, atEOF: atEOF) else {
                if atEOF { throw MeshFailure.protocolError("The paired machine's answer was cut short.") }
                return nil
            }
            return MeshExchangeResponse(status: head.status, body: try Self.text(body))
        }
    }

    /// The body's bytes once complete, by its framing; nil while more must arrive.
    private func body(of head: Head, atEOF: Bool) throws -> ArraySlice<UInt8>? {
        if head.status == 204 || head.status == 304 { return [] }
        if head.chunked { return try Self.dechunk(data, from: head.bodyStart, limit: limit).map { $0[...] } }
        if let length = head.contentLength {
            guard length <= limit else { throw MeshFailure.tooLarge }
            guard data.count - head.bodyStart >= length else { return nil }
            return data[head.bodyStart..<(head.bodyStart + length)]
        }
        // Delimited by the end of the stream (the request asked for Connection: close).
        return atEOF ? data[head.bodyStart...] : nil
    }

    /// A body as UTF-8; anything else is not an answer this app reads.
    private static func text<C: Collection>(_ bytes: C) throws -> String where C.Element == UInt8 {
        guard let decoded = String(bytes: bytes, encoding: .utf8) else {
            throw MeshFailure.protocolError("The paired machine's answer is not UTF-8.")
        }
        return decoded
    }

    /// Status lines, headers and chunk sizes: bytes, read one to one.
    private static func latin1<C: Collection>(_ bytes: C) -> String where C.Element == UInt8 {
        String(bytes: bytes, encoding: .isoLatin1) ?? ""
    }

    private static let crlf: [UInt8] = [13, 10]

    private static func find(_ needle: [UInt8], in data: [UInt8], from: Int) -> Int? {
        guard data.count >= needle.count, from <= data.count - needle.count else { return nil }
        var index = from
        while index <= data.count - needle.count {
            if data[index] == needle[0] && Array(data[index..<(index + needle.count)]) == needle { return index }
            index += 1
        }
        return nil
    }

    private static func head(_ data: [UInt8], from start: Int, atEOF: Bool) throws -> Head? {
        guard let end = find([13, 10, 13, 10], in: data, from: start) else {
            if atEOF { throw MeshFailure.protocolError("The paired machine's answer was cut short.") }
            return nil
        }
        let lines = latin1(data[start..<end]).components(separatedBy: "\r\n")
        guard let statusLine = lines.first else { throw MeshFailure.protocolError("The answer has no status line.") }
        let parts = statusLine.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count >= 2, parts[0].hasPrefix("HTTP/1."), parts[1].count == 3,
              let status = Int(parts[1]), (100...599).contains(status)
        else {
            throw MeshFailure.protocolError("The answer is not HTTP/1.1.")
        }
        let framing = try Framing(headers: lines.dropFirst())
        return Head(
            status: status,
            bodyStart: end + 4,
            contentLength: framing.chunked ? nil : framing.contentLength,
            chunked: framing.chunked
        )
    }

    /// How a body is delimited, from its headers.
    private struct Framing {
        var contentLength: Int?
        var chunked = false

        init<Lines: Sequence>(headers: Lines) throws where Lines.Element == String {
            for line in headers {
                guard let colon = line.firstIndex(of: ":") else {
                    throw MeshFailure.protocolError("The answer has a malformed header.")
                }
                let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                if name == "content-length" {
                    guard !value.isEmpty, value.utf8.allSatisfy({ (48...57).contains($0) }), let length = Int(value),
                          contentLength == nil || contentLength == length
                    else {
                        throw MeshFailure.protocolError("The answer has an invalid Content-Length.")
                    }
                    contentLength = length
                } else if name == "transfer-encoding" {
                    // Exactly one `chunked`: anything else frames the body ambiguously.
                    guard value.lowercased() == "chunked", !chunked else {
                        throw MeshFailure.protocolError("The answer uses a transfer coding this app does not read.")
                    }
                    chunked = true
                }
            }
            if chunked && contentLength != nil {
                throw MeshFailure.protocolError("The answer frames its body two ways.")
            }
        }
    }

    /// The decoded body once the last chunk and its trailers arrived, else nil.
    /// Chunk sizes are bounded by the response limit before any offset
    /// arithmetic, so a peer's size can never overflow it.
    private static func dechunk(_ data: [UInt8], from start: Int, limit: Int) throws -> [UInt8]? {
        var body: [UInt8] = []
        var index = start
        while true {
            guard let lineEnd = find(crlf, in: data, from: index) else { return nil }
            let sizeText = (latin1(data[index..<lineEnd]).split(separator: ";", maxSplits: 1).first ?? "")
                .trimmingCharacters(in: .whitespaces)
            guard !sizeText.isEmpty, sizeText.utf8.count <= 8, sizeText.utf8.allSatisfy(Self.isHex),
                  let size = Int(sizeText, radix: 16)
            else {
                throw MeshFailure.protocolError("The answer has a malformed chunk.")
            }
            guard size <= limit else { throw MeshFailure.tooLarge }
            index = lineEnd + 2
            if size == 0 { return trailersEnd(data, from: index) == nil ? nil : body }
            guard data.count - index >= size + 2 else { return nil }
            body.append(contentsOf: data[index..<(index + size)])
            guard data[index + size] == 13, data[index + size + 1] == 10 else {
                throw MeshFailure.protocolError("The answer has a malformed chunk.")
            }
            index += size + 2
        }
    }

    private static func isHex(_ byte: UInt8) -> Bool {
        (48...57).contains(byte) || (65...70).contains(byte) || (97...102).contains(byte)
    }

    /// Where the trailers after the last chunk end (past their empty line), or nil while incomplete.
    private static func trailersEnd(_ data: [UInt8], from start: Int) -> Int? {
        var index = start
        while let lineEnd = find(crlf, in: data, from: index) {
            if lineEnd == index { return lineEnd + 2 }
            index = lineEnd + 2
        }
        return nil
    }
}
