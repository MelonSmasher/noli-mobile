import ExpoModulesCore
import UIKit

/// Draws one terminal (`handle`) from the shared core's frames with
/// CoreText and is its keyboard. The grid follows the view's
/// size and the font; a resize goes to the core here, then to JavaScript as
/// `onResize`. A display link redraws on the next frame after the core's
/// generation moves, so output, the predictive-echo overlay, selection and
/// scrolling repaint without JavaScript asking.
///
/// Text input: autocorrection, spell checking, smart punctuation and
/// autocapitalisation are off; IME marked text stays here until committed;
/// hardware keys come through `UIKeyCommand`s that take priority over the
/// system's. Gestures: vertical pan scrolls history, long-press selects a
/// word and dragging extends it, a tap clears the selection, follows an OSC 8
/// link (JavaScript decides whether to open it) or reports `onPress`.
final class NoliTerminalView: ExpoView {
    let onInput = EventDispatcher()
    let onResize = EventDispatcher()
    let onSelection = EventDispatcher()
    let onLink = EventDispatcher()
    let onPress = EventDispatcher()

    var handle = 0 {
        didSet {
            drawnGeneration = nil
            lastGrid = nil
            applyGrid()
            setNeedsDisplay()
        }
    }

    var fontFamily = "" {
        didSet { updateFont() }
    }

    var fontSize: CGFloat = 13 {
        didSet { updateFont() }
    }

    /// The `focused` prop: holds the keyboard while true.
    var wantsFocus = false {
        didSet { updateFocus() }
    }

    var renderer: TerminalRenderer
    private var displayLink: CADisplayLink?
    private var drawnGeneration: UInt64?
    private var lastGrid: (cols: Int, rows: Int)?
    private var scrollRemainder: CGFloat = 0
    private var selectionAnchor: (x: Int, y: Int)?
    var marked = ""
    /// The IME's selection inside `marked`, in UTF-16 offsets.
    var markedSelection = NSRange(location: 0, length: 0)

    var session: TerminalSession? {
        TerminalRegistry.shared.session(handle)
    }

    // UITextInputTraits: a terminal's input is commands and secrets, not prose.
    var autocorrectionType: UITextAutocorrectionType = .no
    var autocapitalizationType: UITextAutocapitalizationType = .none
    var spellCheckingType: UITextSpellCheckingType = .no
    var smartQuotesType: UITextSmartQuotesType = .no
    var smartDashesType: UITextSmartDashesType = .no
    var smartInsertDeleteType: UITextSmartInsertDeleteType = .no
    var inlinePredictionType: UITextInlinePredictionType = .no
    var keyboardType: UIKeyboardType = .default
    var returnKeyType: UIReturnKeyType = .default
    var textContentType: UITextContentType! = nil

    // UITextInput state (the protocol's methods: NoliTerminalView+TextInput.swift).
    let documentStart = TerminalTextPosition(0)
    @objc var markedTextStyle: [NSAttributedString.Key: Any]?
    @objc weak var inputDelegate: UITextInputDelegate?
    private lazy var stringTokenizer = UITextInputStringTokenizer(textInput: self)
    @objc var tokenizer: UITextInputTokenizer { stringTokenizer }

    required init(appContext: AppContext? = nil) {
        renderer = TerminalRenderer(font: TerminalFont(name: "", size: 13, scale: UIScreen.main.scale))
        super.init(appContext: appContext)
        isOpaque = true
        contentMode = .redraw
        isAccessibilityElement = true
        accessibilityLabel = "Terminal"
        accessibilityTraits = [.allowsDirectInteraction, .updatesFrequently]
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
        let pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
        pan.maximumNumberOfTouches = 1
        addGestureRecognizer(pan)
        addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(pressed(_:))))
    }

    // MARK: Font and grid

    private func updateFont() {
        let scale = window?.screen.scale ?? UIScreen.main.scale
        renderer.setFont(TerminalFont(name: fontFamily, size: fontSize, scale: scale))
        lastGrid = nil
        applyGrid()
        drawnGeneration = nil
        setNeedsDisplay()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        applyGrid()
    }

    /// Fits the grid to the view and tells the core and JavaScript when it changed.
    private func applyGrid() {
        guard bounds.width > 0, bounds.height > 0, let session else { return }
        let font = renderer.font
        let cols = max(1, Int(floor(bounds.width / font.cellWidth)))
        let rows = max(1, Int(floor(bounds.height / font.cellHeight)))
        if let lastGrid, lastGrid.cols == cols, lastGrid.rows == rows { return }
        lastGrid = (cols, rows)
        let replies = session.core.resizeCols(
            UInt16(clamping: cols), rows: UInt16(clamping: rows),
            cellWidthPx: UInt32(font.cellWidth * font.scale), cellHeightPx: UInt32(font.cellHeight * font.scale)
        )
        onResize(["cols": cols, "rows": rows, "replies": replies])
    }

    // MARK: Drawing

    override func didMoveToWindow() {
        super.didMoveToWindow()
        displayLink?.invalidate()
        displayLink = nil
        if window != nil {
            let link = CADisplayLink(target: DisplayLinkTarget(self), selector: #selector(DisplayLinkTarget.tick))
            link.add(to: .main, forMode: .common)
            displayLink = link
            updateFont()
            updateFocus()
        }
    }

    fileprivate func tick() {
        guard let session else { return }
        if session.core.state().generation != drawnGeneration { setNeedsDisplay() }
    }

    override func draw(_ rect: CGRect) {
        guard let context = UIGraphicsGetCurrentContext(), let session else { return }
        let started = CACurrentMediaTime()
        let frame = session.core.snapshot()
        renderer.draw(
            frame, in: context, size: bounds.size, cursorAccent: session.cursorAccent, focused: isFirstResponder
        )
        drawnGeneration = frame.generation
        let finished = CACurrentMediaTime()
        session.frameDrawn(generation: frame.generation, drawMs: (finished - started) * 1000, at: finished)
    }

    // MARK: Focus and input

    override var canBecomeFirstResponder: Bool { true }

    private func updateFocus() {
        guard window != nil else { return }
        if wantsFocus, !isFirstResponder {
            becomeFirstResponder()
        } else if !wantsFocus, isFirstResponder {
            resignFirstResponder()
        }
        setNeedsDisplay()
    }

    /// Where terminal input goes: JavaScript's `onInput`; hosted tests read it here.
    lazy var inputSink: (String) -> Void = { [weak self] data in self?.onInput(["data": data]) }

    func emit(_ data: String) {
        guard let session, !data.isEmpty else { return }
        session.inputSent(at: CACurrentMediaTime(), generation: session.core.state().generation)
        // Typing returns to the live screen, as a terminal does.
        session.core.scrollToBottom()
        inputSink(data)
    }

    override var keyCommands: [UIKeyCommand]? {
        TerminalKeys.commands(action: #selector(keyCommand(_:)))
    }

    @objc private func keyCommand(_ command: UIKeyCommand) {
        guard let input = command.input, let session else { return }
        let applicationCursor = session.core.state().applicationCursor.boolValue
        let modifiers = command.modifierFlags
        if let data = TerminalKeys.sequence(input: input, modifiers: modifiers, applicationCursor: applicationCursor) {
            emit(data)
        }
    }

    // MARK: Gestures

    private func cell(at point: CGPoint) -> (x: Int, y: Int) {
        let grid = lastGrid ?? (1, 1)
        let font = renderer.font
        let col = min(max(0, Int(floor(point.x / font.cellWidth))), grid.cols - 1)
        let row = min(max(0, Int(floor(point.y / font.cellHeight))), grid.rows - 1)
        return (col, row)
    }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        guard let session else { return }
        let point = gesture.location(in: self)
        if session.core.hasSelection() {
            session.core.clearSelection()
            onSelection(["active": false, "x": point.x, "y": point.y])
            return
        }
        let (col, row) = cell(at: point)
        if let uri = session.core.hyperlinkAt(x: UInt16(col), y: UInt16(row)) {
            onLink(["uri": uri])
        } else {
            onPress([:])
        }
    }

    @objc private func panned(_ gesture: UIPanGestureRecognizer) {
        guard let session, selectionAnchor == nil else { return }
        if gesture.state == .began { scrollRemainder = 0 }
        let translation = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        // Dragging down shows older lines (negative rows).
        scrollRemainder -= translation.y
        let rows = Int(scrollRemainder / renderer.font.cellHeight)
        if rows != 0 {
            scrollRemainder -= CGFloat(rows) * renderer.font.cellHeight
            session.core.scrollViewport(Int32(rows))
        }
    }

    @objc private func pressed(_ gesture: UILongPressGestureRecognizer) {
        guard let session else { return }
        let point = gesture.location(in: self)
        let (col, row) = cell(at: point)
        switch gesture.state {
        case .began:
            if session.core.selectWordAt(x: UInt16(col), y: UInt16(row)) {
                selectionAnchor = (col, row)
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                onSelection(["active": true, "x": point.x, "y": point.y])
            }
        case .changed:
            if let anchor = selectionAnchor {
                session.core.select(
                    fromAnchorX: UInt16(anchor.x), anchorY: UInt16(anchor.y), toX: UInt16(col), y: UInt16(row)
                )
            }
        case .ended, .cancelled:
            if selectionAnchor != nil { onSelection(["active": true, "x": point.x, "y": point.y]) }
            selectionAnchor = nil
        default:
            break
        }
    }

    // MARK: Accessibility

    override var accessibilityValue: String? {
        get { session?.core.visibleText() }
        set { _ = newValue }
    }
}

/// Breaks the display link's strong reference to its view.
private final class DisplayLinkTarget {
    private weak var view: NoliTerminalView?

    init(_ view: NoliTerminalView) {
        self.view = view
    }

    @objc func tick(_ link: CADisplayLink) {
        guard let view else {
            link.invalidate()
            return
        }
        view.tick()
    }
}

final class TerminalTextPosition: UITextPosition {
    let offset: Int

    init(_ offset: Int) {
        self.offset = offset
    }
}

final class TerminalTextRange: UITextRange {
    let lower: Int
    let upper: Int

    init(_ lower: Int, _ upper: Int) {
        self.lower = lower
        self.upper = upper
    }

    override var start: UITextPosition { TerminalTextPosition(lower) }
    override var end: UITextPosition { TerminalTextPosition(upper) }
    override var isEmpty: Bool { lower == upper }
}
