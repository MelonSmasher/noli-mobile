import SwiftUI

/// The app that hosts NoliVault's unit tests (CocoaPods app spec): the iOS 27
/// SDK needs the scene life cycle, and a hosted bundle gets a Keychain.
@main
struct TestHostApp: App {
    var body: some Scene {
        WindowGroup {
            Text("NoliVault tests")
        }
    }
}
