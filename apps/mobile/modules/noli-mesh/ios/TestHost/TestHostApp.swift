import SwiftUI

/// The app that hosts the noli-mesh runtime tests (TestHost/project.yml).
/// Apps built with the iOS 27 SDK must adopt the scene life cycle; a hosted
/// bundle also gets a Keychain.
@main
struct TestHostApp: App {
    var body: some Scene {
        WindowGroup {
            Text("Noli Mesh tests")
        }
    }
}
