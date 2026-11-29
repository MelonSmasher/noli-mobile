import UIKit
import XCTest

@testable import NoliTerminal

/// The iOS side of the terminal on the real libghostty-vt core: the
/// module's calls, CoreText drawing of predicted cells and the caret, IME
/// commits, hardware keys, and the renderer's throughput (simulator
/// evidence; device feel is #5's).
final class NoliTerminalTests: XCTestCase {
    private var handle = 0
    private var core: NoliTerminalCore { TerminalRegistry.shared.session(handle)!.core }

    override func setUp() {
        super.setUp()
        handle = TerminalRegistry.shared.create(cols: 20, rows: 5, scrollbackLines: 100)
        XCTAssertNotEqual(handle, 0)
    }

    override func tearDown() {
        TerminalRegistry.shared.destroy(handle)
        super.tearDown()
    }

    func testFeedsAndReportsTheScreenInXtermCoordinates() {
        _ = core.feed("hello\r\n1\r\n2\r\n3\r\n4\r\n5\r\n6")
        let state = core.state()
        XCTAssertEqual(state.cursorLine, 6)
        XCTAssertEqual(state.screenTop, 2)
        XCTAssertEqual(core.row(atLine: 0)?.chars.prefix(5).joined(), "hello")
        XCTAssertNil(core.row(atLine: 7))
        XCTAssertEqual(core.feed("\u{1B}[6n"), "\u{1B}[5;2R")
        XCTAssertEqual(core.feed("\u{1B}]52;c;aGVsbG8=\u{07}\u{1B}]0;title\u{07}"), "")
    }

    func testSupplementaryCharactersSurviveTheBridge() {
        _ = core.feed("a😀b")
        let row = core.row(atLine: 0)!
        XCTAssertEqual(row.chars[1], "😀")
        XCTAssertEqual(row.meta[4].intValue, 2)
        XCTAssertEqual(row.chars[3], "b")
        XCTAssertTrue(core.visibleText().hasPrefix("a😀b"))
    }

    /// Pixels: the predicted cell is drawn opaque in its cell's style, the
    /// caret in the cursor colour, and the real cursor under the prediction is not drawn.
    func testDrawsPredictionsAndTheCaret() throws {
        let session = TerminalRegistry.shared.session(handle)!
        session.setTheme([0xEEEEEE, 0x111111, 0xFF0000, 0x00FF00, 0x333333])
        _ = core.feed("$ ")
        core.setOverlayCells([0, 2, -1, -1, 0, 0].map { NSNumber(value: $0) }, chars: ["l"], caretLine: 0, caretCol: 3)
        let renderer = TerminalRenderer(font: TerminalFont(name: "Menlo-Regular", size: 14, scale: 1))
        let font = renderer.font
        let size = CGSize(width: font.cellWidth * 20, height: font.cellHeight * 5)
        let image = UIGraphicsImageRenderer(size: size, format: .init(for: .init(displayScale: 1))).image { context in
            renderer.draw(
                core.snapshot(), in: context.cgContext, size: size, cursorAccent: session.cursorAccent, focused: true
            )
        }
        let caret = try XCTUnwrap(pixel(image, x: font.cellWidth * 3 + 1, y: 1))
        XCTAssertEqual(caret, 0xFF0000)
        let background = try XCTUnwrap(pixel(image, x: font.cellWidth * 2 + 1, y: 1))
        XCTAssertEqual(background, 0x111111)
        // Some glyph pixels of the predicted "l" are drawn in the foreground.
        var lit = false
        for row in 0..<Int(font.cellHeight) {
            for column in 0..<Int(font.cellWidth) {
                let value = pixel(image, x: font.cellWidth * 2 + CGFloat(column), y: CGFloat(row)) ?? 0
                if value != 0x111111 { lit = true }
            }
        }
        XCTAssertTrue(lit)
    }

    func testMarkedTextIsHeldUntilCommitted() {
        let view = NoliTerminalView(appContext: nil)
        view.handle = handle
        var sent: [String] = []
        view.inputSink = { sent.append($0) }
        view.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0))
        XCTAssertEqual(sent, [])
        view.setMarkedText("にほ", selectedRange: NSRange(location: 2, length: 0))
        view.unmarkText()
        view.insertText("a")
        view.insertText("\n")
        view.deleteBackward()
        XCTAssertEqual(sent, ["にほ", "a", "\r", "\u{7F}"])
        XCTAssertEqual(view.autocorrectionType, .no)
        XCTAssertEqual(view.smartQuotesType, .no)
        XCTAssertEqual(view.autocapitalizationType, .none)
    }

    /// An IME edits and selects inside its composition; only the commit reaches the PTY.
    func testMarkedTextHonoursSelectionAndReplacement() {
        let view = NoliTerminalView(appContext: nil)
        view.handle = handle
        var sent: [String] = []
        view.inputSink = { sent.append($0) }
        view.setMarkedText("にほん", selectedRange: NSRange(location: 3, length: 0))
        let end = view.selectedTextRange as? TerminalTextRange
        XCTAssertEqual(end?.lower, 3)
        view.selectedTextRange = TerminalTextRange(1, 2)
        let selected = view.selectedTextRange as? TerminalTextRange
        XCTAssertEqual([selected?.lower, selected?.upper], [1, 2])
        XCTAssertEqual(view.text(in: TerminalTextRange(1, 2)), "ほ")
        view.replace(TerminalTextRange(1, 2), withText: "ホ")
        XCTAssertEqual(sent, [])
        XCTAssertEqual(view.text(in: TerminalTextRange(0, 3)), "にホん")
        let caret = view.selectedTextRange as? TerminalTextRange
        XCTAssertEqual([caret?.lower, caret?.upper], [2, 2])
        // Offsets are UTF-16, as UIKit's: an emoji is two.
        view.setMarkedText("a😀b", selectedRange: NSRange(location: 4, length: 0))
        XCTAssertEqual(view.text(in: TerminalTextRange(1, 3)), "😀")
        view.replace(TerminalTextRange(1, 3), withText: "c")
        view.unmarkText()
        XCTAssertEqual(sent, ["acb"])
        // Without a composition, a replacement is committed text.
        view.replace(TerminalTextRange(0, 0), withText: "x")
        XCTAssertEqual(sent, ["acb", "x"])
    }

    /// Backspace inside a composition deletes the IME's selection, or the
    /// character before a collapsed caret, in UTF-16 offsets; nothing reaches the PTY.
    func testDeleteBackwardHonoursTheMarkedSelection() {
        let view = NoliTerminalView(appContext: nil)
        view.handle = handle
        var sent: [String] = []
        view.inputSink = { sent.append($0) }
        // A selected range: only it goes.
        view.setMarkedText("にほん", selectedRange: NSRange(location: 0, length: 3))
        view.selectedTextRange = TerminalTextRange(1, 2)
        view.deleteBackward()
        XCTAssertEqual(view.text(in: TerminalTextRange(0, 2)), "にん")
        var caret = view.selectedTextRange as? TerminalTextRange
        XCTAssertEqual([caret?.lower, caret?.upper], [1, 1])
        // A collapsed caret mid-composition: the character before it, not the last.
        view.deleteBackward()
        XCTAssertEqual(view.text(in: TerminalTextRange(0, 1)), "ん")
        caret = view.selectedTextRange as? TerminalTextRange
        XCTAssertEqual([caret?.lower, caret?.upper], [0, 0])
        // A caret at the start deletes nothing, and sends no DEL.
        view.deleteBackward()
        XCTAssertEqual(view.text(in: TerminalTextRange(0, 1)), "ん")
        XCTAssertEqual(sent, [])
        // An emoji before the caret is two UTF-16 units and goes whole.
        view.setMarkedText("a😀b", selectedRange: NSRange(location: 3, length: 0))
        view.deleteBackward()
        XCTAssertEqual(view.text(in: TerminalTextRange(0, 2)), "ab")
        caret = view.selectedTextRange as? TerminalTextRange
        XCTAssertEqual([caret?.lower, caret?.upper], [1, 1])
        // A selection spanning an emoji, in UTF-16 offsets.
        view.setMarkedText("a😀b", selectedRange: NSRange(location: 1, length: 2))
        view.deleteBackward()
        view.unmarkText()
        XCTAssertEqual(sent, ["ab"])
    }

    func testHardwareKeysFollowTheCursorKeyMode() {
        let upArrow = UIKeyCommand.inputUpArrow
        XCTAssertEqual(TerminalKeys.sequence(input: upArrow, modifiers: [], applicationCursor: false), "\u{1B}[A")
        XCTAssertEqual(TerminalKeys.sequence(input: upArrow, modifiers: [], applicationCursor: true), "\u{1B}OA")
        XCTAssertEqual(TerminalKeys.sequence(input: "c", modifiers: .control, applicationCursor: false), "\u{03}")
        let escape = UIKeyCommand.inputEscape
        XCTAssertEqual(TerminalKeys.sequence(input: escape, modifiers: [], applicationCursor: false), "\u{1B}")
        XCTAssertEqual(TerminalKeys.sequence(input: "f", modifiers: .alternate, applicationCursor: false), "\u{1B}f")
    }

    /// Sustained output: ~16 MiB of coloured lines (like `cat` of a large
    /// log) parsed through the bridge, with a frame snapshot per 64 KiB as
    /// the view would take. Printed for the MR; asserted only as a floor.
    func testPerformanceSustainedOutput() {
        TerminalRegistry.shared.destroy(handle)
        handle = TerminalRegistry.shared.create(cols: 80, rows: 40, scrollbackLines: 5000)
        var line = ""
        for index in 0..<8 { line += "\u{1B}[3\(index)mcolour \(index) " }
        line += "\u{1B}[0m plain text to the end of the line\r\n"
        let chunk = String(repeating: line, count: (64 * 1024) / line.utf8.count)
        let chunks = (16 * 1024 * 1024) / chunk.utf8.count
        let started = CACurrentMediaTime()
        for _ in 0..<chunks {
            _ = core.feed(chunk)
            _ = core.snapshot()
        }
        let seconds = CACurrentMediaTime() - started
        let mebibytes = Double(chunks * chunk.utf8.count) / 1_048_576
        let rate = mebibytes / seconds
        let summary = String(format: "%.1f MiB in %.2f s = %.1f MiB/s", mebibytes, seconds, rate)
        print("NOLI-PERF sustained output: \(summary)")
        XCTAssertGreaterThan(rate, 1)
    }

    /// Drawing while scrolling history at desktop size (80x40) and a phone's
    /// portrait grid (46x28 at 13 pt): CoreText time per frame, against the
    /// 16.7 ms budget of 60 fps.
    func testPerformanceScrollFrames() {
        for (cols, rows) in [(80, 40), (46, 28)] {
            TerminalRegistry.shared.destroy(handle)
            handle = TerminalRegistry.shared.create(cols: cols, rows: rows, scrollbackLines: 5000)
            for index in 0..<2000 {
                let filler = String(repeating: "x", count: cols - 12)
                _ = core.feed("\u{1B}[3\(index % 8)mline \(index)\u{1B}[0m \(filler)\r\n")
            }
            let session = TerminalRegistry.shared.session(handle)!
            let renderer = TerminalRenderer(font: TerminalFont(name: "JetBrainsMonoNLNFM-Regular", size: 13, scale: 3))
            let font = renderer.font
            let size = CGSize(width: font.cellWidth * CGFloat(cols), height: font.cellHeight * CGFloat(rows))
            let format = UIGraphicsImageRendererFormat(for: .init(displayScale: 3))
            let frames = 240
            var drawMs: [Double] = []
            _ = UIGraphicsImageRenderer(size: size, format: format).image { context in
                for frame in 0..<frames {
                    core.scrollViewport(frame < frames / 2 ? -1 : 1)
                    let started = CACurrentMediaTime()
                    renderer.draw(
                core.snapshot(), in: context.cgContext, size: size, cursorAccent: session.cursorAccent, focused: true
            )
                    drawMs.append((CACurrentMediaTime() - started) * 1000)
                }
            }
            let sorted = drawMs.sorted()
            let mean = drawMs.reduce(0, +) / Double(frames)
            let p95 = sorted[Int(Double(frames) * 0.95)]
            let pattern = "mean %.2f ms, p95 %.2f ms per frame (%.0f frames/s possible)"
            let summary = String(format: pattern, mean, p95, 1000 / mean)
            print("NOLI-PERF scroll \(cols)x\(rows): \(summary)")
            XCTAssertLessThan(mean, 100)
        }
    }

    private func pixel(_ image: UIImage, x originX: CGFloat, y originY: CGFloat) -> UInt32? {
        guard let cgImage = image.cgImage, let data = cgImage.dataProvider?.data,
              let bytes = CFDataGetBytePtr(data) else { return nil }
        let scale = image.scale
        let column = Int(originX * scale)
        let row = Int(originY * scale)
        guard column < cgImage.width, row < cgImage.height else { return nil }
        let offset = row * cgImage.bytesPerRow + column * (cgImage.bitsPerPixel / 8)
        let info = cgImage.bitmapInfo
        let first = UInt32(bytes[offset]), second = UInt32(bytes[offset + 1]), third = UInt32(bytes[offset + 2])
        // BGRA (little-endian, premultiplied first) or RGBA.
        if info.contains(.byteOrder32Little) { return (third << 16) | (second << 8) | first }
        return (first << 16) | (second << 8) | third
    }
}
