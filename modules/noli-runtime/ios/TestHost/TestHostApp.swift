import SwiftUI

/// The app that hosts NoliRuntime's unit tests (CocoaPods app spec). Apps
/// built with the iOS 27 SDK must adopt the scene life cycle, which the
/// generated default host lacks; a hosted bundle also gets a Keychain.
@main
struct TestHostApp: App {
    var body: some Scene {
        WindowGroup {
            Text("NoliRuntime tests")
        }
    }
}
