import UIKit

/// Hardware-keyboard keys the text input system never delivers as text,
/// encoded as xterm does. Captured as UIKeyCommands with
/// `wantsPriorityOverSystemBehavior` (as T3 Code does, MIT,
/// https://github.com/pingdotgg/t3code): while a text input is first
/// responder, UIKit routes arrows, Tab and Escape through text editing
/// before responder press callbacks would see them.
enum TerminalKeys {
    /// Inputs Ctrl turns into a C0 control byte.
    private static let controlInputs = "abcdefghijklmnopqrstuvwxyz@[\\]^_ /?"
    /// Inputs Alt/Option prefixes with ESC (meta sends escape).
    private static let altInputs = "abcdefghijklmnopqrstuvwxyz0123456789`-=[]\\;',./"
    /// iOS 15's `UIKeyCommand.inputDelete`.
    static let deleteInput = "\u{8}"

    static func commands(action: Selector) -> [UIKeyCommand] {
        var commands: [UIKeyCommand] = []
        func add(_ input: String, _ modifiers: UIKeyModifierFlags) {
            let command = UIKeyCommand(input: input, modifierFlags: modifiers, action: action)
            command.wantsPriorityOverSystemBehavior = true
            commands.append(command)
        }
        let special = [
            UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow,
            UIKeyCommand.inputLeftArrow, UIKeyCommand.inputRightArrow,
            UIKeyCommand.inputHome, UIKeyCommand.inputEnd,
            UIKeyCommand.inputPageUp, UIKeyCommand.inputPageDown,
            UIKeyCommand.inputEscape, "\t"
        ]
        for input in special { add(input, []) }
        add("\t", .shift)
        for input in [UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow,
                      UIKeyCommand.inputLeftArrow, UIKeyCommand.inputRightArrow] {
            add(input, .alternate)
        }
        for character in controlInputs {
            add(String(character), .control)
            add(String(character), [.control, .shift])
        }
        for character in altInputs {
            add(String(character), .alternate)
            add(String(character), [.alternate, .shift])
        }
        add(deleteInput, .alternate)
        return commands
    }

    // swiftlint:disable cyclomatic_complexity
    /// The bytes a key sends; nil for keys the terminal does not take.
    /// `applicationCursor` is DECCKM (DEC mode 1): arrows, Home and End
    /// send SS3 (`ESC O`) instead of CSI.
    /// One branch per key family, as xterm's table.
    static func sequence(input: String, modifiers: UIKeyModifierFlags, applicationCursor: Bool) -> String? {
        // swiftlint:enable cyclomatic_complexity
        if let cursor = cursorKey(input) {
            if modifiers.contains(.alternate) { return "\u{1B}" + csi(cursor) }
            return applicationCursor ? "\u{1B}O" + cursor : csi(cursor)
        }
        switch input {
        case UIKeyCommand.inputPageUp: return "\u{1B}[5~"
        case UIKeyCommand.inputPageDown: return "\u{1B}[6~"
        case UIKeyCommand.inputEscape: return "\u{1B}"
        case "\t": return modifiers.contains(.shift) ? "\u{1B}[Z" : "\t"
        case deleteInput: return modifiers.contains(.alternate) ? "\u{1B}\u{7F}" : "\u{7F}"
        default: break
        }
        if modifiers.contains(.control) {
            guard let scalar = input.lowercased().unicodeScalars.first,
                  let control = controlByte(scalar) else { return nil }
            return modifiers.contains(.alternate) ? "\u{1B}" + control : control
        }
        if modifiers.contains(.alternate) {
            return "\u{1B}" + (modifiers.contains(.shift) ? input.uppercased() : input)
        }
        return nil
    }

    private static func cursorKey(_ input: String) -> String? {
        switch input {
        case UIKeyCommand.inputUpArrow: return "A"
        case UIKeyCommand.inputDownArrow: return "B"
        case UIKeyCommand.inputRightArrow: return "C"
        case UIKeyCommand.inputLeftArrow: return "D"
        case UIKeyCommand.inputHome: return "H"
        case UIKeyCommand.inputEnd: return "F"
        default: return nil
        }
    }

    private static func csi(_ final: String) -> String { "\u{1B}[" + final }

    private static func controlByte(_ scalar: Unicode.Scalar) -> String? {
        switch scalar {
        case "a"..."z": return String(UnicodeScalar(UInt8(scalar.value - 96)))
        case "@", " ": return "\u{0}"
        case "[": return "\u{1B}"
        case "\\": return "\u{1C}"
        case "]": return "\u{1D}"
        case "^": return "\u{1E}"
        case "_", "/": return "\u{1F}"
        case "?": return "\u{7F}"
        default: return nil
        }
    }
}
