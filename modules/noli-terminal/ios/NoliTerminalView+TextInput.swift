import UIKit

/// The terminal view as the system keyboard sees it (UIKeyInput and
/// UITextInput). The document is only the IME's marked text, so a
/// composition shows in the keyboard and reaches the terminal once committed.
extension NoliTerminalView: UITextInput {
    // UIKeyInput
    var hasText: Bool { true }

    func insertText(_ text: String) {
        // The text replaces any composition and is committed.
        marked = ""
        markedSelection = NSRange(location: 0, length: 0)
        emit(text.replacingOccurrences(of: "\r\n", with: "\r").replacingOccurrences(of: "\n", with: "\r"))
    }

    func deleteBackward() {
        guard !marked.isEmpty else {
            emit("\u{7F}")
            return
        }
        // Inside a composition: the selected range, or the character before
        // a collapsed caret (a whole surrogate pair or composed sequence), in
        // UTF-16 offsets. A caret at the start deletes nothing.
        let text = marked as NSString
        let selection = clamped(markedSelection.location, markedSelection.location + markedSelection.length)
        let target: NSRange
        if selection.length > 0 {
            target = selection
        } else if selection.location > 0 {
            target = text.rangeOfComposedCharacterSequence(at: selection.location - 1)
        } else {
            return
        }
        marked = text.replacingCharacters(in: target, with: "")
        markedSelection = NSRange(location: target.location, length: 0)
    }

    // UITextInput: the document is only the IME's marked text, in UTF-16
    // offsets as UIKit counts them. The IME edits and selects inside it;
    // only committing the composition (unmarkText, insertText) reaches the PTY.

    /// `range` within the marked text, clamped.
    private func clamped(_ lower: Int, _ upper: Int) -> NSRange {
        let length = marked.utf16.count
        let start = max(0, min(lower, length))
        return NSRange(location: start, length: max(start, min(upper, length)) - start)
    }

    func text(in range: UITextRange) -> String? {
        guard let range = range as? TerminalTextRange else { return nil }
        return (marked as NSString).substring(with: clamped(range.lower, range.upper))
    }

    func replace(_ range: UITextRange, withText text: String) {
        guard !marked.isEmpty, let range = range as? TerminalTextRange else {
            // Nothing is being composed: a replacement (dictation, a
            // suggestion) is text the user entered.
            insertText(text)
            return
        }
        let target = clamped(range.lower, range.upper)
        marked = (marked as NSString).replacingCharacters(in: target, with: text)
        markedSelection = NSRange(location: target.location + text.utf16.count, length: 0)
    }

    var selectedTextRange: UITextRange? {
        get { TerminalTextRange(markedSelection.location, markedSelection.location + markedSelection.length) }
        set {
            guard let range = newValue as? TerminalTextRange else { return }
            markedSelection = clamped(range.lower, range.upper)
        }
    }

    var markedTextRange: UITextRange? {
        marked.isEmpty ? nil : TerminalTextRange(0, marked.utf16.count)
    }

    /// `selectedRange` is relative to the marked text, as UIKit passes it.
    func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        marked = markedText ?? ""
        markedSelection = clamped(selectedRange.location, selectedRange.location + selectedRange.length)
    }

    func unmarkText() {
        let held = marked
        marked = ""
        markedSelection = NSRange(location: 0, length: 0)
        if !held.isEmpty { emit(held) }
    }

    var beginningOfDocument: UITextPosition { documentStart }
    var endOfDocument: UITextPosition { TerminalTextPosition(marked.utf16.count) }

    func textRange(from fromPosition: UITextPosition, to toPosition: UITextPosition) -> UITextRange? {
        guard let lower = fromPosition as? TerminalTextPosition, let upper = toPosition as? TerminalTextPosition else {
            return nil
        }
        return TerminalTextRange(min(lower.offset, upper.offset), max(lower.offset, upper.offset))
    }

    func position(from position: UITextPosition, offset: Int) -> UITextPosition? {
        guard let position = position as? TerminalTextPosition else { return nil }
        let target = position.offset + offset
        return target < 0 || target > marked.utf16.count ? nil : TerminalTextPosition(target)
    }

    func position(from position: UITextPosition, in direction: UITextLayoutDirection, offset: Int) -> UITextPosition? {
        switch direction {
        case .left, .up: return self.position(from: position, offset: -offset)
        default: return self.position(from: position, offset: offset)
        }
    }

    func compare(_ position: UITextPosition, to other: UITextPosition) -> ComparisonResult {
        let lhs = (position as? TerminalTextPosition)?.offset ?? 0
        let rhs = (other as? TerminalTextPosition)?.offset ?? 0
        return lhs < rhs ? .orderedAscending : (lhs > rhs ? .orderedDescending : .orderedSame)
    }

    func offset(from: UITextPosition, to toPosition: UITextPosition) -> Int {
        ((toPosition as? TerminalTextPosition)?.offset ?? 0) - ((from as? TerminalTextPosition)?.offset ?? 0)
    }

    func position(within range: UITextRange, farthestIn direction: UITextLayoutDirection) -> UITextPosition? {
        guard let range = range as? TerminalTextRange else { return nil }
        switch direction {
        case .left, .up: return TerminalTextPosition(range.lower)
        default: return TerminalTextPosition(range.upper)
        }
    }

    func characterRange(byExtending position: UITextPosition, in direction: UITextLayoutDirection) -> UITextRange? {
        guard let position = position as? TerminalTextPosition else { return nil }
        return TerminalTextRange(position.offset, position.offset)
    }

    func baseWritingDirection(
        for position: UITextPosition, in direction: UITextStorageDirection
    ) -> NSWritingDirection {
        .leftToRight
    }

    func setBaseWritingDirection(_ writingDirection: NSWritingDirection, for range: UITextRange) {}

    /// The IME's candidate bar sits at the terminal's cursor.
    func firstRect(for range: UITextRange) -> CGRect { caretRect(for: documentStart) }

    func caretRect(for position: UITextPosition) -> CGRect {
        guard let state = session?.core.state() else { return .zero }
        let row = Int(state.cursorLine) - Int(state.viewportTop)
        return renderer.cellRect(col: Int(state.cursorX), row: max(0, row))
    }

    func selectionRects(for range: UITextRange) -> [UITextSelectionRect] { [] }
    func closestPosition(to point: CGPoint) -> UITextPosition? { endOfDocument }
    func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? { range.end }
    func characterRange(at point: CGPoint) -> UITextRange? { nil }
}
