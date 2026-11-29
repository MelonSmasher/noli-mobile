import CoreGraphics
import CoreText
import UIKit

/// The terminal font and the cell grid it defines, snapped to device pixels.
final class TerminalFont {
    /// Regular, bold, italic, bold italic (index = bold | italic << 1).
    let variants: [CTFont]
    /// Whether a variant is drawn by synthesis (stroke for bold, shear for
    /// italic) because the family has no such face.
    let syntheticBold: [Bool]
    let syntheticItalic: [Bool]
    let cellWidth: CGFloat
    let cellHeight: CGFloat
    /// From a cell's top edge down to the baseline.
    let baseline: CGFloat
    /// Below the baseline, positive.
    let underlineOffset: CGFloat
    let strikeOffset: CGFloat
    let lineThickness: CGFloat
    let scale: CGFloat
    let size: CGFloat

    /// `name` is a PostScript name; the system monospaced font stands in when
    /// no such font is installed.
    init(name: String, size: CGFloat, scale: CGFloat) {
        let size = size > 0 ? size : 14
        let requested = CTFontCreateWithName(name as CFString, size, nil)
        let regular = CTFontCopyPostScriptName(requested) as String == name
            ? requested
            : UIFont.monospacedSystemFont(ofSize: size, weight: .regular) as CTFont
        var variants = [regular]
        var syntheticBold = [false]
        var syntheticItalic = [false]
        for index in 1..<4 {
            var traits: CTFontSymbolicTraits = []
            if index & 1 != 0 { traits.insert(.traitBold) }
            if index & 2 != 0 { traits.insert(.traitItalic) }
            let styled = CTFontCreateCopyWithSymbolicTraits(regular, size, nil, traits, traits)
            let actual = styled.map { CTFontGetSymbolicTraits($0) } ?? []
            variants.append(styled ?? regular)
            syntheticBold.append(index & 1 != 0 && !actual.contains(.traitBold))
            syntheticItalic.append(index & 2 != 0 && !actual.contains(.traitItalic))
        }
        self.variants = variants
        self.syntheticBold = syntheticBold
        self.syntheticItalic = syntheticItalic
        self.scale = scale
        self.size = size

        var glyph = CGGlyph(0)
        var character = UniChar(77)  // "M"
        CTFontGetGlyphsForCharacters(regular, &character, &glyph, 1)
        var advance = CGSize.zero
        CTFontGetAdvancesForGlyphs(regular, .horizontal, &glyph, &advance, 1)
        let ascent = CTFontGetAscent(regular)
        let descent = CTFontGetDescent(regular)
        let leading = CTFontGetLeading(regular)
        cellWidth = max(1, (advance.width * scale).rounded()) / scale
        cellHeight = max(1, ((ascent + descent + leading) * scale).rounded(.up)) / scale
        baseline = (((cellHeight - ascent - descent) / 2 + ascent) * scale).rounded() / scale
        underlineOffset = max(1 / scale, -CTFontGetUnderlinePosition(regular))
        strikeOffset = (CTFontGetXHeight(regular) / 2 * scale).rounded() / scale
        lineThickness = max(1, (CTFontGetUnderlineThickness(regular) * scale).rounded()) / scale
    }
}

/// Draws a `NoliTerminalFrame` with CoreGraphics: background runs, the
/// cursor, glyph runs of one colour and face positioned on the cell grid,
/// clusters and characters the font lacks through CoreText's font fallback
/// (emoji), then decorations. Colours are final in the frame; the renderer
/// adds only the cursor. Not thread-safe: one per view.
final class TerminalRenderer {
    private(set) var font: TerminalFont
    /// Glyphs of the four faces: ASCII in arrays, the rest in dictionaries.
    /// 0 marks a character the face lacks.
    private var asciiGlyphs: [[CGGlyph]]
    private var glyphs: [[UInt32: CGGlyph]] = Array(repeating: [:], count: 4)
    private var fallbackLines: [String: CTLine] = [:]
    private var runGlyphs: [CGGlyph] = []
    private var runPositions: [CGPoint] = []

    init(font: TerminalFont) {
        self.font = font
        asciiGlyphs = Self.asciiGlyphs(font)
    }

    func setFont(_ font: TerminalFont) {
        self.font = font
        asciiGlyphs = Self.asciiGlyphs(font)
        glyphs = Array(repeating: [:], count: 4)
        fallbackLines = [:]
    }

    private static func asciiGlyphs(_ font: TerminalFont) -> [[CGGlyph]] {
        font.variants.map { face in
            var characters = (0..<128).map { UniChar($0) }
            var result = [CGGlyph](repeating: 0, count: 128)
            CTFontGetGlyphsForCharacters(face, &characters, &result, 128)
            return result
        }
    }

    // swiftlint:disable cyclomatic_complexity
    /// Draws `frame` into `context`, whose origin is the top-left corner and
    /// whose y axis points down (UIKit's), filling `size`.
    /// `cursorAccent` colours text under a block cursor; an unfocused block
    /// cursor is drawn hollow, as xterm does.
    /// The cursor shapes branch here; splitting them only moves the switch.
    func draw(_ frame: NoliTerminalFrame, in context: CGContext, size: CGSize, cursorAccent: UInt32, focused: Bool) {
        // swiftlint:enable cyclomatic_complexity
        fill(context, frame.background, CGRect(origin: .zero, size: size))
        let cols = frame.cols
        let rows = frame.rows
        guard cols > 0, rows > 0 else { return }
        let backgrounds = frame.backgrounds
        let cellHeight = font.cellHeight
        for row in 0..<rows {
            var col = 0
            while col < cols {
                let color = backgrounds[row * cols + col]
                var end = col + 1
                while end < cols, backgrounds[row * cols + end] == color { end += 1 }
                if color != frame.background {
                    fill(context, color, cellRect(col: col, row: row, width: end - col))
                }
                col = end
            }
        }

        var cursorShape: NoliTerminalCursorShape?
        var cursorIndex = -1
        var cursorRect = CGRect.zero
        if frame.cursorX >= 0, frame.cursorY >= 0, frame.cursorX < cols, frame.cursorY < rows {
            let index = frame.cursorY * cols + frame.cursorX
            cursorRect = cellRect(col: frame.cursorX, row: frame.cursorY, width: max(1, Int(frame.widths[index])))
            cursorShape = frame.cursorShape == .block && !focused ? .hollowBlock : frame.cursorShape
            if cursorShape == .block {
                fill(context, frame.cursorColor, cursorRect)
                cursorIndex = index
            }
        }

        drawText(frame, in: context, size: size, cursorIndex: cursorIndex, cursorAccent: cursorAccent)
        drawDecorations(frame, in: context, cursorIndex: cursorIndex, cursorAccent: cursorAccent)

        let thickness = max(1, (font.size / 12 * font.scale).rounded()) / font.scale
        switch cursorShape {
        case .bar:
            fill(context, frame.cursorColor, CGRect(x: cursorRect.minX, y: cursorRect.minY,
                                                   width: thickness, height: cellHeight))
        case .underline:
            fill(context, frame.cursorColor, CGRect(x: cursorRect.minX, y: cursorRect.maxY - thickness,
                                                   width: cursorRect.width, height: thickness))
        case .hollowBlock:
            setStroke(context, frame.cursorColor)
            context.setLineWidth(thickness)
            context.stroke(cursorRect.insetBy(dx: thickness / 2, dy: thickness / 2))
        default:
            break
        }
    }

    func cellRect(col: Int, row: Int, width: Int = 1) -> CGRect {
        CGRect(x: CGFloat(col) * font.cellWidth, y: CGFloat(row) * font.cellHeight,
               width: CGFloat(width) * font.cellWidth, height: font.cellHeight)
    }

    private func drawText(_ frame: NoliTerminalFrame, in context: CGContext, size: CGSize,
                          cursorIndex: Int, cursorAccent: UInt32) {
        let cols = frame.cols
        let scalars = frame.scalars
        let foregrounds = frame.foregrounds
        let decorations = frame.decorations
        let widths = frame.widths
        context.saveGState()
        defer { context.restoreGState() }
        // CoreText draws in a y-up space: flip, and measure baselines from the bottom.
        context.translateBy(x: 0, y: size.height)
        context.scaleBy(x: 1, y: -1)

        var runColor: UInt32 = 0
        var runFace = 0
        func flush() {
            guard !runGlyphs.isEmpty else { return }
            drawGlyphRun(in: context, color: runColor, face: runFace)
            runGlyphs.removeAll(keepingCapacity: true)
            runPositions.removeAll(keepingCapacity: true)
        }

        for row in 0..<frame.rows {
            let baselineY = size.height - (CGFloat(row) * font.cellHeight + font.baseline)
            for col in 0..<cols {
                let index = row * cols + col
                let scalar = scalars[index]
                if scalar == 0 || scalar == 0x20 || widths[index] == 0 { continue }
                let color = index == cursorIndex ? cursorAccent : foregrounds[index]
                let face = Int(decorations[index] & 3)
                let originX = CGFloat(col) * font.cellWidth
                let glyph = scalar == NoliTerminalComplexText ? 0 : glyph(for: scalar, face: face)
                if glyph == 0 {
                    flush()
                    let text = scalar == NoliTerminalComplexText
                        ? frame.text(at: index)
                        : String(Character(Unicode.Scalar(scalar) ?? "\u{FFFD}"))
                    drawFallback(text, face: face, color: color, in: context,
                                 origin: CGPoint(x: originX, y: baselineY), cells: max(1, Int(widths[index])))
                    continue
                }
                if !runGlyphs.isEmpty, color != runColor || face != runFace { flush() }
                runColor = color
                runFace = face
                runGlyphs.append(glyph)
                runPositions.append(CGPoint(x: originX, y: baselineY))
            }
        }
        flush()
    }

    private func drawGlyphRun(in context: CGContext, color: UInt32, face: Int) {
        setFill(context, color)
        let synthetic = font.syntheticBold[face] || font.syntheticItalic[face]
        if synthetic { context.saveGState() }
        if font.syntheticBold[face] {
            setStroke(context, color)
            context.setLineWidth(max(1 / font.scale, font.size / 24))
            context.setTextDrawingMode(.fillStroke)
        }
        if font.syntheticItalic[face] {
            context.textMatrix = CGAffineTransform(a: 1, b: 0, c: 0.2, d: 1, tx: 0, ty: 0)
        }
        runGlyphs.withUnsafeBufferPointer { glyphs in
            runPositions.withUnsafeBufferPointer { positions in
                CTFontDrawGlyphs(
                    font.variants[face], glyphs.baseAddress!, positions.baseAddress!, glyphs.count, context
                )
            }
        }
        if synthetic {
            context.textMatrix = .identity
            context.restoreGState()
        }
    }

    // swiftlint:disable function_parameter_count
    /// Text the face lacks, through CoreText's cascade (emoji, CJK, symbols),
    /// squeezed into its cells when the fallback face is wider.
    /// One call per fallback cluster from the run loop, without a struct per cell.
    private func drawFallback(_ text: String, face: Int, color: UInt32, in context: CGContext,
                              origin: CGPoint, cells: Int) {
        // swiftlint:enable function_parameter_count
        let key = "\(face)\u{0}\(text)"
        let line: CTLine
        if let cached = fallbackLines[key] {
            line = cached
        } else {
            if fallbackLines.count > 1024 { fallbackLines.removeAll(keepingCapacity: true) }
            let attributes: [CFString: Any] = [
                kCTFontAttributeName: font.variants[face],
                kCTForegroundColorFromContextAttributeName: true
            ]
            line = CTLineCreateWithAttributedString(
                CFAttributedStringCreate(nil, text as CFString, attributes as CFDictionary)
            )
            fallbackLines[key] = line
        }
        setFill(context, color)
        let available = CGFloat(cells) * font.cellWidth
        let width = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        context.saveGState()
        context.translateBy(x: origin.x, y: origin.y)
        if width > available, width > 0 { context.scaleBy(x: available / width, y: 1) }
        context.textPosition = .zero
        CTLineDraw(line, context)
        context.restoreGState()
    }

    private func glyph(for scalar: UInt32, face: Int) -> CGGlyph {
        if scalar < 128 { return asciiGlyphs[face][Int(scalar)] }
        if let cached = glyphs[face][scalar] { return cached }
        var units: [UniChar] = []
        if let value = Unicode.Scalar(scalar) { units = Array(String(Character(value)).utf16) }
        var result = [CGGlyph](repeating: 0, count: max(1, units.count))
        let found = !units.isEmpty && CTFontGetGlyphsForCharacters(font.variants[face], units, &result, units.count)
        // A surrogate pair maps to one glyph followed by 0.
        let glyph = found ? result[0] : 0
        glyphs[face][scalar] = glyph
        return glyph
    }

    private func drawDecorations(_ frame: NoliTerminalFrame, in context: CGContext,
                                 cursorIndex: Int, cursorAccent: UInt32) {
        let cols = frame.cols
        let decorations = frame.decorations
        let foregrounds = frame.foregrounds
        let mask = NoliTerminalCellFlags.underline.rawValue | NoliTerminalCellFlags.strikethrough.rawValue
            | NoliTerminalCellFlags.overline.rawValue
        for row in 0..<frame.rows {
            for col in 0..<cols {
                let index = row * cols + col
                let bits = decorations[index]
                if bits & mask == 0 { continue }
                let color = index == cursorIndex ? cursorAccent : foregrounds[index]
                let cell = cellRect(col: col, row: row)
                if bits & NoliTerminalCellFlags.underline.rawValue != 0 {
                    let lineY = min(cell.minY + font.baseline + font.underlineOffset, cell.maxY - font.lineThickness)
                    fill(context, color, CGRect(x: cell.minX, y: lineY, width: cell.width, height: font.lineThickness))
                }
                if bits & NoliTerminalCellFlags.strikethrough.rawValue != 0 {
                    let lineY = cell.minY + font.baseline - font.strikeOffset
                    fill(context, color, CGRect(x: cell.minX, y: lineY, width: cell.width, height: font.lineThickness))
                }
                if bits & NoliTerminalCellFlags.overline.rawValue != 0 {
                    let line = CGRect(x: cell.minX, y: cell.minY, width: cell.width, height: font.lineThickness)
                    fill(context, color, line)
                }
            }
        }
    }

    private func fill(_ context: CGContext, _ rgb: UInt32, _ rect: CGRect) {
        setFill(context, rgb)
        context.fill(rect)
    }

    private func setFill(_ context: CGContext, _ rgb: UInt32) {
        context.setFillColor(red: Self.red(rgb), green: Self.green(rgb), blue: Self.blue(rgb), alpha: 1)
    }

    private func setStroke(_ context: CGContext, _ rgb: UInt32) {
        context.setStrokeColor(red: Self.red(rgb), green: Self.green(rgb), blue: Self.blue(rgb), alpha: 1)
    }

    static func red(_ rgb: UInt32) -> CGFloat { CGFloat((rgb >> 16) & 0xFF) / 255 }
    static func green(_ rgb: UInt32) -> CGFloat { CGFloat((rgb >> 8) & 0xFF) / 255 }
    static func blue(_ rgb: UInt32) -> CGFloat { CGFloat(rgb & 0xFF) / 255 }
}
