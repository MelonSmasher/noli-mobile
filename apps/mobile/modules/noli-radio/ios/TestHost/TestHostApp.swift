import SwiftUI

/// The app that hosts NoliRadio's unit tests (CocoaPods app spec), with the
/// audio background mode the radio needs. Apps built with the iOS 27 SDK must
/// adopt the scene life cycle, which the generated default host lacks.
@main
struct TestHostApp: App {
    var body: some Scene {
        WindowGroup {
            Text("NoliRadio tests")
        }
    }
}
