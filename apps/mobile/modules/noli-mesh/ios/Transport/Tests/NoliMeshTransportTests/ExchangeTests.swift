import Foundation
@testable import NoliMeshTransport
import XCTest

/// `exchange()`: the native path allowlist and HTTP/1.1 over a dialled stream.
final class ExchangeTests: XCTestCase {
    override func setUp() {
        super.setUp()
        signal(SIGPIPE, SIG_IGN)
    }

    func testOnlyTheAllowedRequestsAreBuilt() throws {
        for (method, path) in [("POST", "/api/mesh/session"), ("GET", "/api/mesh/update"),
                               ("POST", "/api/mesh/update"), ("GET", "/.well-known/noli/environment")] {
            XCTAssertNoThrow(try MeshExchangeRequest(method: method, path: path, body: method == "POST" ? "{}" : nil))
        }
        let refused: [(String, String)] = [
            ("GET", "/api/mesh/session"),
            ("POST", "/.well-known/noli/environment"),
            ("GET", "/ws"),
            ("GET", "/api/orchestration"),
            ("POST", "/api/mesh/session/"),
            ("POST", "/api/mesh/session?x=1"),
            ("POST", "/api/mesh/../mesh/session"),
            ("post", "/api/mesh/session"),
            ("PUT", "/api/mesh/update"),
            ("DELETE", "/api/mesh/update"),
            ("GET", "http://127.0.0.1/.well-known/noli/environment"),
            ("GET", "/.well-known/noli/environment\r\nX: 1"),
            ("GET", "")
        ]
        for (method, path) in refused {
            XCTAssertThrowsError(try MeshExchangeRequest(method: method, path: path, body: nil), "\(method) \(path)") { error in
                XCTAssertEqual((error as? MeshFailure)?.code, "not_allowed")
            }
        }
        XCTAssertThrowsError(try MeshExchangeRequest(method: "GET", path: "/api/mesh/update", body: "{}"))
        XCTAssertThrowsError(try MeshExchangeRequest(
            method: "POST", path: "/api/mesh/session", body: String(repeating: "x", count: 16 * 1024 + 1)
        ))
    }

    func testARefusedPathIsNeverDialled() throws {
        let dialer = FakeDialer()
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        XCTAssertEqual(exchange(transport, machineA, "GET", "/api/orchestration").failureCode, "not_allowed")
        XCTAssertTrue(dialer.dials.isEmpty)
    }

    func testTheRequestGoesOverAnUnforwardedDial() throws {
        let dialer = FakeDialer()
        var seen = ""
        let seenLock = NSLock()
        dialer.serve = { dial in
            var head: [UInt8] = []
            var byte: [UInt8] = [0]
            while !head.containsHeadEnd, Posix.read(dial.peer, into: &byte) == 1 { head += byte }
            let body = readBytes(dial.peer, count: 15).0
            seenLock.withLock { seen = utf8(head + body) }
            writeAll(dial.peer, Array(grantResponse(guarded: true).utf8))
            close(dial.peer)
        }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        let body = "{\"clientKind\":1}"
        let response = try exchange(transport, machineA, "POST", "/api/mesh/session", String(body.prefix(15))).get()
        XCTAssertEqual(response.status, 200)
        XCTAssertTrue(response.body.contains("\"forwardedGuard\":true"))
        XCTAssertEqual(dialer.dials.map(\.forwarded), [false], "exchange() never uses the forwarded dial")
        let request = seenLock.withLock { seen }
        XCTAssertTrue(request.hasPrefix("POST /api/mesh/session HTTP/1.1\r\n"), request)
        XCTAssertTrue(request.contains("\r\nContent-Length: 15\r\n"))
        XCTAssertTrue(request.contains("\r\nContent-Type: application/json\r\n"))
        XCTAssertTrue(request.contains("\r\nConnection: close\r\n"))
        XCTAssertTrue(request.hasSuffix("\r\n\r\n" + body.prefix(15)))
    }

    func testAnswersAreReadByLengthChunksOrClose() throws {
        struct Case {
            let raw: String
            let status: Int
            let body: String
        }
        let cases = [
            Case(raw: "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello", status: 200, body: "hello"),
            Case(raw: "HTTP/1.1 200 OK\r\ncontent-length: 5\r\nX-Other: y\r\n\r\nhelloEXTRA", status: 200, body: "hello"),
            Case(
                raw: "HTTP/1.1 409 Conflict\r\nTransfer-Encoding: chunked\r\n\r\n4;ext=1\r\nwiki\r\n5\r\npedia\r\n0\r\nTrailer: x\r\n\r\n",
                status: 409,
                body: "wikipedia"
            ),
            Case(raw: "HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\nno grant", status: 403, body: "no grant"),
            Case(raw: "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 202 Accepted\r\nContent-Length: 2\r\n\r\n{}", status: 202, body: "{}"),
            Case(raw: "HTTP/1.1 204 No Content\r\n\r\n", status: 204, body: ""),
            Case(raw: "HTTP/1.0 200 OK\r\n\r\nold", status: 200, body: "old")
        ]
        for testCase in cases {
            let dialer = FakeDialer()
            dialer.serve = { answer($0, with: testCase.raw) }
            let transport = MeshTransport(dialer: dialer) { _ in }
            let response = try exchange(transport, machineA, "GET", "/.well-known/noli/environment").get()
            XCTAssertEqual(response.status, testCase.status, testCase.raw)
            XCTAssertEqual(response.body, testCase.body, testCase.raw)
            transport.shutdown()
        }
    }

    func testMalformedOrCutShortAnswersFail() throws {
        for raw in [
            "",
            "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nshort",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel",
            "SSH-2.0-OpenSSH\r\n\r\n",
            "HTTP/1.1 2000 OK\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\n",
            "HTTP/1.1 101 Switching Protocols\r\n\r\n",
            // Framing that another reader could take another way.
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: +2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n+2\r\n{}\r\n0\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n123456789\r\nx\r\n0\r\n\r\n",
            // A chunk line with extensions and no size.
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n;17\r\n{}\r\n0\r\n\r\n",
            // Only HTTP/1.1 and HTTP/1.0 status lines.
            "HTTP/1.2 200 OK\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.10 200 OK\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/2 200 OK\r\nContent-Length: 2\r\n\r\n{}",
            // Header lines another reader could frame another way.
            "HTTP/1.1 200 OK\r\nX: v\nTransfer-Encoding: chunked\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nContent-Length : 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\nX-A: b\r\n folded: x\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\r\n: v\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 200 OK\rX\r\nContent-Length: 2\r\n\r\n{}",
            // Only space and tab are trimmed around a value, as on Android.
            "HTTP/1.1 200 OK\r\nContent-Length: 2\u{0C}\r\n\r\n{}",
            // Chunk extensions and trailers follow the same rules.
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2;x\ny\r\n{}\r\n0\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2;x\u{01}\r\n{}\r\n0\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\nnot a trailer\r\n\r\n",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\nX : y\r\n\r\n"
        ] {
            let dialer = FakeDialer()
            dialer.serve = { answer($0, with: raw) }
            let transport = MeshTransport(dialer: dialer) { _ in }
            XCTAssertEqual(exchange(transport, machineA, "GET", "/api/mesh/update").failureCode, "protocol", raw)
            transport.shutdown()
        }
    }

    func testABodyThatIsNotUTF8Fails() throws {
        let dialer = FakeDialer()
        dialer.serve = { dial in
            var head: [UInt8] = []
            var byte: [UInt8] = [0]
            while !head.containsHeadEnd, Posix.read(dial.peer, into: &byte) == 1 { head += byte }
            writeAll(dial.peer, Array("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n".utf8) + [0xFF, 0xFE])
            close(dial.peer)
        }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        XCTAssertEqual(exchange(transport, machineA, "GET", "/.well-known/noli/environment").failureCode, "protocol")
    }

    func testABodyWithAByteOrderMarkFails() throws {
        // Foundation would drop it and Android would keep it: neither platform reads one.
        let dialer = FakeDialer()
        dialer.serve = { dial in
            _ = readRequest(dial.peer)
            let body: [UInt8] = [0xEF, 0xBB, 0xBF] + Array("{\"forwardedGuard\":true}".utf8)
            writeAll(dial.peer, Array("HTTP/1.1 200 OK\r\nContent-Length: \(body.count)\r\n\r\n".utf8) + body)
            close(dial.peer)
        }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        XCTAssertEqual(exchange(transport, machineA, "GET", "/.well-known/noli/environment").failureCode, "protocol")
    }

    func testAContentLengthBeyondThirtyTwoBitsIsTooLarge() throws {
        let dialer = FakeDialer()
        dialer.serve = { answer($0, with: "HTTP/1.1 200 OK\r\nContent-Length: 3000000000\r\n\r\n{}") }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        XCTAssertEqual(exchange(transport, machineA, "GET", "/api/mesh/update").failureCode, "too_large")
    }

    func testAnAnswerOverTheLimitFails() throws {
        let dialer = FakeDialer()
        dialer.serve = { dial in
            answer(dial, with: "HTTP/1.1 200 OK\r\nContent-Length: 300000\r\n\r\n" + String(repeating: "x", count: 300_000))
        }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        XCTAssertEqual(exchange(transport, machineA, "GET", "/api/mesh/update").failureCode, "too_large")
        dialer.serve = { dial in
            // Headers that never end are bounded too.
            answer(dial, with: "HTTP/1.1 200 OK\r\n" + String(repeating: "X-A: b\r\n", count: 40_000))
        }
        XCTAssertEqual(exchange(transport, machineA, "GET", "/api/mesh/update").failureCode, "too_large")
    }

    func testAHugeChunkSizeIsRefusedNotTrusted() throws {
        // A size near Int.max must never reach offset arithmetic; one over the limit is too large.
        for size in ["7fffffffffffffff", "ffffffff", "40001"] {
            let dialer = FakeDialer()
            dialer.serve = { answer($0, with: "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n\(size)\r\nabc") }
            let transport = MeshTransport(dialer: dialer) { _ in }
            let code = exchange(transport, machineA, "GET", "/api/mesh/update").failureCode
            XCTAssertTrue(code == "too_large" || code == "protocol", "\(size): \(String(describing: code))")
            transport.shutdown()
        }
    }

    func testAChunkThatCannotFitIsRefusedAtOnce() throws {
        // Under the limit alone, but not after the head: refused before its data, while the
        // machine keeps the stream open, rather than waiting for bytes that could never fit.
        let dialer = FakeDialer()
        dialer.serve = { dial in
            _ = readRequest(dial.peer)
            writeAll(dial.peer, Array("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3fff0\r\nabc".utf8))
            setReceiveTimeout(dial.peer, milliseconds: 20_000)
            _ = readToEnd(dial.peer)
            close(dial.peer)
        }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        let started = Date()
        XCTAssertEqual(exchange(transport, machineA, "GET", "/api/mesh/update").failureCode, "too_large")
        XCTAssertLessThan(Date().timeIntervalSince(started), 3, "refused at once")
    }

    func testAnAnswerInTinyPiecesIsReadWhole() throws {
        // One byte at a time, a chunked answer still decodes (the parser keeps its place).
        let raw = "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" +
            "4\r\nwiki\r\n5;x=1\r\npedia\r\n0\r\nTrailer: y\r\n\r\n"
        let dialer = FakeDialer()
        dialer.serve = { dial in
            _ = readRequest(dial.peer)
            for byte in Array(raw.utf8) { writeAll(dial.peer, [byte]) }
            close(dial.peer)
        }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        let response = try exchange(transport, machineA, "GET", "/api/mesh/update").get()
        XCTAssertEqual(response.status, 200)
        XCTAssertEqual(response.body, "wikipedia")
    }

    func testTheParserKeepsItsPlaceAcrossOneByteFeeds() throws {
        // Fed straight to the parser, byte by byte: every framing reads the same as whole.
        struct Case {
            let raw: String
            let status: Int
            let body: String
        }
        let cases = [
            Case(raw: "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" +
                "4\r\nwiki\r\n5;x=1\r\npedia\r\n0\r\nTrailer: y\r\nOther: z\r\n\r\n", status: 200, body: "wikipedia"),
            Case(raw: "HTTP/1.1 201 Created\r\nContent-Length: 3\r\n\r\nabc", status: 201, body: "abc"),
            Case(raw: "HTTP/1.1 204 No Content\r\n\r\n", status: 204, body: "")
        ]
        for testCase in cases {
            let (raw, status, body) = (testCase.raw, testCase.status, testCase.body)
            var parser = HTTPResponseParser(limit: 1024)
            var response: MeshExchangeResponse?
            let bytes = Array(raw.utf8)
            for (index, byte) in bytes.enumerated() {
                response = try parser.feed([byte][...])
                if response != nil {
                    XCTAssertEqual(index, bytes.count - 1, "complete only at its last byte: \(raw)")
                }
            }
            XCTAssertEqual(response?.status, status, raw)
            XCTAssertEqual(response?.body, body, raw)
        }
        // A close-delimited body is complete at the end of the stream.
        var parser = HTTPResponseParser(limit: 1024)
        for byte in Array("HTTP/1.1 200 OK\r\n\r\nall".utf8) { XCTAssertNil(try parser.feed([byte][...])) }
        XCTAssertEqual(try parser.finish().body, "all")
        // A malformed chunk line fails as soon as its line ends.
        var bad = HTTPResponseParser(limit: 1024)
        let head = Array("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n;17\r".utf8)
        for byte in head { XCTAssertNil(try bad.feed([byte][...])) }
        XCTAssertThrowsError(try bad.feed([10][...])) { error in
            XCTAssertEqual((error as? MeshFailure)?.code, "protocol")
        }
    }

    func testAMachineThatNeverFinishesTimesOutWhileItKeepsSending() throws {
        let dialer = FakeDialer()
        dialer.serve = { dial in
            _ = readRequest(dial.peer)
            writeAll(dial.peer, Array("HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\n".utf8))
            for _ in 0..<2000 where writeAll(dial.peer, [0x41]) { usleep(1000) }
            close(dial.peer)
        }
        var options = MeshTransport.Options()
        options.exchange.timeoutMs = 300
        let transport = MeshTransport(dialer: dialer, options: options) { _ in }
        defer { transport.shutdown() }
        let started = Date()
        XCTAssertEqual(exchange(transport, machineA, "GET", "/api/mesh/update").failureCode, "unavailable")
        XCTAssertLessThan(Date().timeIntervalSince(started), 1.5)
    }

    func testASilentMachineTimesOut() throws {
        let dialer = FakeDialer()
        dialer.serve = { dial in
            Thread.sleep(forTimeInterval: 2)
            close(dial.peer)
        }
        var options = MeshTransport.Options()
        options.exchange.timeoutMs = 300
        let transport = MeshTransport(dialer: dialer, options: options) { _ in }
        defer { transport.shutdown() }
        let started = Date()
        XCTAssertEqual(exchange(transport, machineA, "GET", "/api/mesh/update").failureCode, "unavailable")
        XCTAssertLessThan(Date().timeIntervalSince(started), 1.5)
    }

    func testTheBackgroundEndsAnExchangeInFlight() throws {
        let dialer = FakeDialer()
        let machineClosed = expectation(description: "the exchange's descriptor is closed")
        dialer.serve = { dial in
            setReceiveTimeout(dial.peer, milliseconds: 5000)
            _ = readBytes(dial.peer, count: 10)
            XCTAssertEqual(readToEnd(dial.peer).1, .closed)
            close(dial.peer)
            machineClosed.fulfill()
        }
        let transport = MeshTransport(dialer: dialer) { _ in }
        defer { transport.shutdown() }
        let done = DispatchSemaphore(value: 0)
        var outcome: Result<MeshExchangeResponse, MeshFailure>?
        transport.exchange(machineA, try MeshExchangeRequest(method: "GET", path: "/api/mesh/update", body: nil)) {
            outcome = $0
            done.signal()
        }
        XCTAssertTrue(eventually { dialer.dials.count == 1 })
        Thread.sleep(forTimeInterval: 0.1)
        transport.enterBackground()
        XCTAssertEqual(done.wait(timeout: .now() + 2), .success, "it ends within a poll slice")
        XCTAssertEqual(outcome?.failureCode, "cancelled")
        wait(for: [machineClosed], timeout: 5)
    }

    func testGuardDetection() {
        XCTAssertTrue(MeshTransport.carriesGuard("{\"bearerToken\":\"t\",\"forwardedGuard\":true}"))
        XCTAssertFalse(MeshTransport.carriesGuard("{\"bearerToken\":\"t\"}"))
        XCTAssertFalse(MeshTransport.carriesGuard("{\"forwardedGuard\":1}"))
        XCTAssertFalse(MeshTransport.carriesGuard("{\"forwardedGuard\":\"true\"}"))
        XCTAssertFalse(MeshTransport.carriesGuard("{\"forwardedGuard\":false}"))
        XCTAssertFalse(MeshTransport.carriesGuard("[true]"))
        XCTAssertFalse(MeshTransport.carriesGuard("not json"))
    }

    func testGuardDetectionIsStrictAndMatchesAndroid() {
        // The same cases as Android's strict reader: both platforms read a guard from the same answers.
        let refused = [
            "{\"forwardedGuard\":true}garbage",
            "{'forwardedGuard':true}",
            "{forwardedGuard:true}",
            "{\"forwardedGuard\":true,}",
            "{\"forwardedGuard\":true;\"a\":1}",
            "{\"forwardedGuard\":True}",
            "{\"forwardedGuard\":true",
            "{\"a\":" + String(repeating: "[", count: 100) + String(repeating: "]", count: 100) + ",\"forwardedGuard\":true}",
            "{\"nested\":{\"forwardedGuard\":true}}",
            "{\"forwardedGuard\":true,\"forwardedGuard\":false}",
            "{\"forwarded\\u+047uard\":true}",
            "{\"forwarded\\u-047uard\":true}",
            "{\"forwarded\\u004Guard\":true}"
        ]
        for body in refused { XCTAssertFalse(MeshTransport.carriesGuard(body), body) }
        let accepted = [
            " {\"bearerToken\":\"t\\u00e9\\n\",\"protocolVersions\":[2,-1.5e3],\"x\":null,\"forwardedGuard\":true} ",
            "{\"forwardedGuard\":false,\"forwardedGuard\":true}",
            "{\"forwarded\\u0047uard\":true}"
        ]
        for body in accepted { XCTAssertTrue(MeshTransport.carriesGuard(body), body) }
    }
}
