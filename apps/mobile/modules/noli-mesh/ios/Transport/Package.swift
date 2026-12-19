// swift-tools-version:5.9
//
// The loopback transport of the noli-mesh module (listener, forwarder,
// exchange, per-machine lanes) as a package of its own, so its tests run as
// plain `swift test` on a Mac: no Expo, no Mesh Core, no simulator. The pod
// (`NoliMeshRuntime.podspec`) compiles the same sources into the module.
import PackageDescription

let package = Package(
    name: "NoliMeshTransport",
    platforms: [.macOS(.v14), .iOS("18.0")],
    products: [.library(name: "NoliMeshTransport", targets: ["NoliMeshTransport"])],
    targets: [
        .target(name: "NoliMeshTransport"),
        .testTarget(name: "NoliMeshTransportTests", dependencies: ["NoliMeshTransport"])
    ],
    swiftLanguageVersions: [.v5]
)
