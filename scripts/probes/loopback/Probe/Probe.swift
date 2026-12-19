import Darwin
import Network
import SwiftUI
import UIKit

let probePort: UInt16 = 47321

final class ProbeLog: ObservableObject {
    static let shared = ProbeLog()
    @Published var lines: [String] = []
    private let url: URL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("probe.log")
    private let formatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    func write(_ message: String) {
        let line = "\(formatter.string(from: Date())) \(message)"
        NSLog("PROBE %@", line)
        if let data = (line + "\n").data(using: .utf8) {
            if let handle = try? FileHandle(forWritingTo: url) {
                handle.seekToEndOfFile()
                handle.write(data)
                try? handle.close()
            } else {
                try? data.write(to: url)
            }
        }
        DispatchQueue.main.async { self.lines.append(line) }
    }
}

func log(_ message: String) { ProbeLog.shared.write(message) }

/// Plain HTTP GET over a raw socket, so ATS plays no part: who answers on the port?
func rawGet(timeout: Int32 = 3) -> String {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return "socket errno=\(errno)" }
    defer { close(fd) }
    var tv = timeval(tv_sec: Int(timeout), tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    var on: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = probePort.bigEndian
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    let rc = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    if rc != 0 { return "connect errno=\(errno) (\(String(cString: strerror(errno))))" }
    let request = "GET /raw HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"
    _ = request.withCString { send(fd, $0, strlen($0), 0) }
    var buffer = [UInt8](repeating: 0, count: 512)
    let n = recv(fd, &buffer, buffer.count, 0)
    if n <= 0 { return "connected, recv=\(n) errno=\(errno) (\(String(cString: strerror(errno))))" }
    let text = String(decoding: buffer[0..<n], as: UTF8.self)
    return "answered: " + (text.components(separatedBy: "\r\n\r\n").last ?? text)
}

// MARK: - Listener role

final class ListenerProbe {
    var listener: NWListener?
    var generation = 0

    func start() {
        generation += 1
        let gen = generation
        do {
            let params = NWParameters.tcp
            params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: probePort)!)
            let l = try NWListener(using: params)
            l.stateUpdateHandler = { state in log("listener[\(gen)] state=\(state)") }
            l.newConnectionHandler = { conn in
                conn.start(queue: .global())
                conn.receive(minimumIncompleteLength: 1, maximumLength: 4096) { _, _, _, _ in
                    let body = "listener"
                    let reply = "HTTP/1.1 200 OK\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n\(body)"
                    conn.send(content: reply.data(using: .utf8), completion: .contentProcessed { _ in conn.cancel() })
                }
            }
            l.start(queue: .global())
            listener = l
            log("listener[\(gen)] started on 127.0.0.1:\(probePort)")
        } catch {
            log("listener[\(gen)] create failed: \(error)")
        }
    }

    func atsChecks() {
        for raw in ["http://127.0.0.1:\(probePort)/ats", "http://localhost:\(probePort)/ats"] {
            let url = URL(string: raw)!
            URLSession.shared.dataTask(with: url) { data, response, error in
                if let error = error as NSError? {
                    log("ATS \(raw): error domain=\(error.domain) code=\(error.code) \(error.localizedDescription)")
                } else {
                    let status = (response as? HTTPURLResponse)?.statusCode ?? -1
                    log("ATS \(raw): status=\(status) body=\(String(decoding: data ?? Data(), as: UTF8.self))")
                }
            }.resume()
        }
        let ws = URLSession.shared.webSocketTask(with: URL(string: "ws://127.0.0.1:\(probePort)/ws")!)
        ws.resume()
        ws.receive { result in
            if case let .failure(error) = result {
                let ns = error as NSError
                log("ATS ws://127.0.0.1: error domain=\(ns.domain) code=\(ns.code) \(ns.localizedDescription) (a non-101 reply is expected; -1022 would be ATS)")
            } else {
                log("ATS ws://127.0.0.1: received a message")
            }
        }
    }

    func onForeground() {
        log("foreground: listener state=\(String(describing: listener?.state)) raw self-test → \(rawGet())")
        guard let old = listener else { return }
        old.stateUpdateHandler = { state in
            log("old listener state=\(state)")
            if case .cancelled = state {
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) {
                    self.start()
                    DispatchQueue.global().asyncAfter(deadline: .now() + 1) {
                        log("after rebind on the same port: state=\(String(describing: self.listener?.state)) raw self-test → \(rawGet())")
                    }
                }
            }
        }
        old.cancel()
    }
}

// MARK: - Squatter role

final class SquatterProbe {
    var timer: Timer?
    var squatFD: Int32 = -1
    var attempts = 0

    func start() {
        log("squatter launched")
        tick()
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.tick() }
    }

    func tryBind(reuse: Bool) -> (Int32, String) {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return (-1, "socket errno=\(errno)") }
        if reuse {
            var on: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, socklen_t(MemoryLayout<Int32>.size))
            setsockopt(fd, SOL_SOCKET, SO_REUSEPORT, &on, socklen_t(MemoryLayout<Int32>.size))
        }
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = probePort.bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let rc = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        if rc != 0 {
            let e = errno
            close(fd)
            return (-1, "bind(reuse=\(reuse)) errno=\(e) (\(String(cString: strerror(e))))")
        }
        if listen(fd, 8) != 0 {
            let e = errno
            close(fd)
            return (-1, "listen(reuse=\(reuse)) errno=\(e)")
        }
        return (fd, "BOUND (reuse=\(reuse))")
    }

    func serve(_ fd: Int32) {
        DispatchQueue.global().async {
            while true {
                let client = accept(fd, nil, nil)
                if client < 0 { return }
                var buffer = [UInt8](repeating: 0, count: 4096)
                let n = recv(client, &buffer, buffer.count, 0)
                if n > 0 {
                    let head = String(decoding: buffer[0..<min(n, 200)], as: UTF8.self)
                        .replacingOccurrences(of: "\r\n", with: " | ")
                    log("SQUATTER RECEIVED a request: \(head)")
                }
                let body = "squatter"
                let reply = "HTTP/1.1 200 OK\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n\(body)"
                _ = reply.withCString { send(client, $0, strlen($0), 0) }
                close(client)
            }
        }
    }

    func tick() {
        attempts += 1
        if squatFD >= 0 {
            log("tick \(attempts): holding port; raw get → \(rawGet())")
            return
        }
        let plain = tryBind(reuse: false)
        if plain.0 >= 0 { squatFD = plain.0; log("tick \(attempts): \(plain.1)"); serve(plain.0); return }
        let reused = tryBind(reuse: true)
        if reused.0 >= 0 { squatFD = reused.0; log("tick \(attempts): \(plain.1); \(reused.1)"); serve(reused.0); return }
        log("tick \(attempts): \(plain.1); \(reused.1); raw get → \(rawGet())")
    }
}

// MARK: - App

@main
struct ProbeApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var delegate
    @ObservedObject var probeLog = ProbeLog.shared
    var body: some Scene {
        WindowGroup {
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    Text(AppDelegate.role).font(.headline)
                    ForEach(Array(probeLog.lines.enumerated()), id: \.offset) { _, line in
                        Text(line).font(.system(size: 10, design: .monospaced))
                    }
                }.padding()
            }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    static let role = (Bundle.main.object(forInfoDictionaryKey: "ProbeRole") as? String) ?? "listener"
    let listenerProbe = ListenerProbe()
    let squatterProbe = SquatterProbe()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        application.isIdleTimerDisabled = true
        log("launch role=\(AppDelegate.role) pid=\(getpid())")
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            log("didEnterBackground")
        }
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            log("willEnterForeground")
            if AppDelegate.role == "listener" { self?.listenerProbe.onForeground() }
        }
        if AppDelegate.role == "listener" {
            listenerProbe.start()
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                self?.listenerProbe.atsChecks()
                log("startup raw self-test → \(rawGet())")
            }
        } else {
            squatterProbe.start()
        }
        return true
    }
}
