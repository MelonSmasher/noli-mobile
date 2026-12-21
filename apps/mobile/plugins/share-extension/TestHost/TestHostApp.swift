import SwiftUI

/// The app that hosts the share extension's tests (TestHost/project.yml). Apps built with the iOS 27
/// SDK must adopt the scene life cycle.
@main
struct TestHostApp: App {
    var body: some Scene {
        WindowGroup {
            Text("Noli share extension tests")
        }
    }
}
