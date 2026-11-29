import Foundation
import QuartzCore

/// Newest-last samples, bounded: old samples fall off the front.
struct SampleRing {
    private(set) var samples: [Double] = []
    let capacity: Int

    init(capacity: Int) {
        self.capacity = capacity
        samples.reserveCapacity(capacity)
    }

    mutating func append(_ sample: Double) {
        if samples.count == capacity { samples.removeFirst() }
        samples.append(sample)
    }
}

/// One terminal handle: the core plus what its views measure. JavaScript
/// owns its life (`create`/`destroy`); views look it up per frame, so a
/// destroyed terminal is freed once an in-flight draw lets go of it.
final class TerminalSession {
    static let sampleCapacity = 240

    let core: NoliTerminalCore
    private let lock = NSLock()
    private var frameMs = SampleRing(capacity: sampleCapacity)
    private var inputToPaintMs = SampleRing(capacity: sampleCapacity)
    private var frames = 0
    /// The oldest key event not yet painted, and the generation it saw.
    private var pendingInput: (time: CFTimeInterval, generation: UInt64)?
    private var cursorAccentColor: UInt32 = 0x000000

    init(core: NoliTerminalCore) {
        self.core = core
    }

    /// Text under a block cursor (xterm `cursorAccent`), from the last theme.
    var cursorAccent: UInt32 {
        lock.withLock { cursorAccentColor }
    }

    func setTheme(_ colors: [Int]) {
        core.setThemeColors(colors.map { NSNumber(value: $0) })
        if colors.count > 3 {
            let accent = UInt32(truncatingIfNeeded: colors[3]) & 0xFFFFFF
            lock.withLock { cursorAccentColor = accent }
        }
    }

    /// A view emitted terminal input at `time`, when the core was at `generation`.
    func inputSent(at time: CFTimeInterval, generation: UInt64) {
        lock.withLock {
            if pendingInput == nil { pendingInput = (time, generation) }
        }
    }

    /// A view drew `generation` in `drawMs`, finishing at `time`.
    func frameDrawn(generation: UInt64, drawMs: Double, at time: CFTimeInterval) {
        lock.withLock {
            frames += 1
            frameMs.append(drawMs)
            if let pending = pendingInput, generation != pending.generation {
                inputToPaintMs.append((time - pending.time) * 1000)
                pendingInput = nil
            }
        }
    }

    func stats() -> [String: Any] {
        lock.withLock {
            ["inputToPaintMs": inputToPaintMs.samples, "frameMs": frameMs.samples, "frames": frames]
        }
    }
}

/// The process-wide handle table: every JavaScript runtime and every view
/// sees the same terminals.
final class TerminalRegistry {
    static let shared = TerminalRegistry()

    private let lock = NSLock()
    private var sessions: [Int: TerminalSession] = [:]
    private var lastHandle = 0

    /// 0 when the core could not be created.
    func create(cols: Int, rows: Int, scrollbackLines: Int) -> Int {
        guard let core = NoliTerminalCore(
            cols: UInt16(clamping: max(cols, 1)),
            rows: UInt16(clamping: max(rows, 1)),
            scrollbackLines: UInt32(clamping: max(scrollbackLines, 0))
        ) else { return 0 }
        let session = TerminalSession(core: core)
        return lock.withLock {
            lastHandle += 1
            sessions[lastHandle] = session
            return lastHandle
        }
    }

    func destroy(_ handle: Int) {
        lock.withLock { sessions[handle] = nil }
    }

    func session(_ handle: Int) -> TerminalSession? {
        lock.withLock { sessions[handle] }
    }
}
