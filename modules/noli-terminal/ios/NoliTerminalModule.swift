import ExpoModulesCore
import UIKit

/// The JavaScript face of the terminals (`modules/noli-terminal/src/native.ts`).
/// Every function is synchronous: the predictor reads the screen on the
/// JavaScript thread between keystrokes. Handles belong to the process
/// (`TerminalRegistry`); unknown handles read as empty and writes to them
/// are ignored, as a destroyed terminal's would be.
public final class NoliTerminalModule: Module {
    private let registry = TerminalRegistry.shared

    // Expo's module builder takes every JavaScript function in this one body.
    // swiftlint:disable:next function_body_length
    public func definition() -> ModuleDefinition {
        Name("NoliTerminal")

        Function("create") { (cols: Int, rows: Int, scrollbackLines: Int) -> Int in
            self.registry.create(cols: cols, rows: rows, scrollbackLines: scrollbackLines)
        }

        Function("destroy") { (handle: Int) in
            self.registry.destroy(handle)
        }

        Function("feed") { (handle: Int, data: String) -> String in
            self.registry.session(handle)?.core.feed(data) ?? ""
        }

        Function("reset") { (handle: Int) in
            self.registry.session(handle)?.core.reset()
        }

        Function("state") { (handle: Int) -> [Int] in
            guard let state = self.registry.session(handle)?.core.state() else { return [] }
            return Self.encode(state)
        }

        Function("row") { (handle: Int, line: Int) -> [Any]? in
            guard line >= 0, line <= Int(UInt32.max),
                  let row = self.registry.session(handle)?.core.row(atLine: UInt32(line))
            else { return nil }
            return [row.chars, row.meta]
        }

        Function("setOverlay") { (handle: Int, cells: [Int], chars: [String?], caretLine: Int, caretCol: Int) in
            self.registry.session(handle)?.core.setOverlayCells(
                cells.map { NSNumber(value: $0) },
                chars: chars.map { text -> Any in text.map { $0 as Any } ?? NSNull() },
                caretLine: caretLine,
                caretCol: caretCol
            )
        }

        Function("setTheme") { (handle: Int, colors: [Int]) in
            self.registry.session(handle)?.setTheme(colors)
        }

        Function("selectionText") { (handle: Int) -> String? in
            self.registry.session(handle)?.core.selectionText()
        }

        Function("clearSelection") { (handle: Int) in
            self.registry.session(handle)?.core.clearSelection()
        }

        Function("scrollToBottom") { (handle: Int) in
            self.registry.session(handle)?.core.scrollToBottom()
        }

        Function("visibleText") { (handle: Int) -> String in
            self.registry.session(handle)?.core.visibleText() ?? ""
        }

        Function("stats") { (handle: Int) -> [String: Any] in
            self.registry.session(handle)?.stats() ?? ["inputToPaintMs": [Double](), "frameMs": [Double](), "frames": 0]
        }

        // Copy and Paste for the selection actions and the key bar.
        Function("copyText") { (text: String) in
            UIPasteboard.general.string = text
        }

        AsyncFunction("pasteText") { () -> String? in
            UIPasteboard.general.string
        }.runOnQueue(.main)

        View(NoliTerminalView.self) {
            Events("onInput", "onResize", "onSelection", "onLink", "onPress")

            Prop("handle") { (view: NoliTerminalView, handle: Int) in
                view.handle = handle
            }

            Prop("fontFamily") { (view: NoliTerminalView, fontFamily: String) in
                view.fontFamily = fontFamily
            }

            Prop("fontSize") { (view: NoliTerminalView, fontSize: Double) in
                view.fontSize = CGFloat(fontSize)
            }

            Prop("focused") { (view: NoliTerminalView, focused: Bool) in
                view.wantsFocus = focused
            }
        }
    }

    /// `[cols, rows, cursorX, cursorLine, screenTop, viewportTop, flags, generation]`.
    static func encode(_ state: NoliTerminalState) -> [Int] {
        var flags = 0
        if state.alternate.boolValue { flags |= 1 }
        if state.cursorVisible.boolValue { flags |= 2 }
        if state.applicationCursor.boolValue { flags |= 4 }
        if state.bracketedPaste.boolValue { flags |= 8 }
        if state.mouseTracking.boolValue { flags |= 16 }
        return [
            Int(state.cols), Int(state.rows), Int(state.cursorX), Int(state.cursorLine),
            Int(state.screenTop), Int(state.viewportTop), flags, Int(clamping: state.generation)
        ]
    }
}
