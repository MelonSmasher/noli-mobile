import SwiftUI

/// The app that hosts NoliVoice's unit tests (CocoaPods app spec), with the
/// microphone and speech recognition purpose strings. Apps built with the
/// iOS 27 SDK must adopt the scene life cycle, which the generated default
/// host lacks.
@main
struct TestHostApp: App {
    var body: some Scene {
        WindowGroup {
            Text("NoliVoice tests")
        }
    }
}
