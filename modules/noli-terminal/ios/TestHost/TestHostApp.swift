import SwiftUI

/// The app that hosts NoliTerminal's unit and performance tests (CocoaPods
/// app spec). Apps built with the iOS 27 SDK must adopt the scene life
/// cycle, which the generated default host lacks; a hosted bundle also gets
/// a window, so views under test can become first responder.
@main
struct TestHostApp: App {
    var body: some Scene {
        WindowGroup {
            Text("NoliTerminal tests")
        }
    }
}
