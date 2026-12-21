import ExpoModulesCore

public class NoliTerminalModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NoliTerminalSurface")

    // Bumped when native hardware-keyboard handling changes; surfaced in the JS debug
    // logs so a stale native binary is distinguishable from a broken key pipeline.
    Constants([
      "hardwareKeyRevision": 4,
      "outputRevision": 1,
    ])

    View(NoliTerminalView.self) {
      AsyncFunction("writeOutput") { (view: NoliTerminalView, data: String, reset: Bool) in
        view.writeOutput(data, reset: reset)
      }

      AsyncFunction("resetInput") { (view: NoliTerminalView) in
        view.resetInputField()
      }

      Prop("terminalKey") { (view: NoliTerminalView, terminalKey: String) in
        view.terminalKey = terminalKey
      }

      Prop("initialBuffer") { (view: NoliTerminalView, initialBuffer: String) in
        view.initialBuffer = initialBuffer
      }

      Prop("fontSize") { (view: NoliTerminalView, fontSize: Double) in
        view.fontSize = CGFloat(fontSize)
      }

      Prop("fontFamily") { (view: NoliTerminalView, fontFamily: String) in
        view.fontFamily = fontFamily
      }

      Prop("focusRequest") { (view: NoliTerminalView, focusRequest: Double) in
        view.focusRequest = focusRequest
      }

      Prop("readOnly") { (view: NoliTerminalView, readOnly: Bool) in
        view.readOnly = readOnly
      }

      Prop("autoFocus") { (view: NoliTerminalView, autoFocus: Bool) in
        view.autoFocus = autoFocus
      }

      Prop("appearanceScheme") { (view: NoliTerminalView, appearanceScheme: String) in
        view.appearanceScheme = appearanceScheme
      }

      Prop("themeConfig") { (view: NoliTerminalView, themeConfig: String) in
        view.themeConfig = themeConfig
      }

      Prop("backgroundColor") { (view: NoliTerminalView, backgroundColor: String) in
        view.backgroundColorHex = backgroundColor
      }

      Prop("foregroundColor") { (view: NoliTerminalView, foregroundColor: String) in
        view.foregroundColorHex = foregroundColor
      }

      Prop("mutedForegroundColor") { (view: NoliTerminalView, mutedForegroundColor: String) in
        view.mutedForegroundColorHex = mutedForegroundColor
      }

      Prop("captureRequest") { (view: NoliTerminalView, request: Double) in
        view.captureRequest = request
      }

      Prop("sharedGrid") { (view: NoliTerminalView, sharedGrid: [Int]) in
        view.sharedGrid = sharedGrid
      }
      Events("onInput", "onResize", "onCapture", "onPaste")

      OnViewDidUpdateProps { (view: NoliTerminalView) in
        view.applyPendingBuffer()
      }
    }
  }
}
