// swift-tools-version:5.9
// Built by Hari - MIT License
// Vendored from HariAI apple/Packages/HariAICore (Nearby, LocalSend v2). See VENDORED.md for the source commit.
import PackageDescription

let package = Package(
    name: "Nearby",
    platforms: [.macOS(.v13)],
    products: [.library(name: "Nearby", targets: ["Nearby"])],
    dependencies: [
        // Only linked off Apple platforms (Windows compile check); the Mac uses system CryptoKit.
        .package(url: "https://github.com/apple/swift-crypto.git", from: "3.0.0")
    ],
    targets: [
        .target(name: "Nearby",
                dependencies: [.product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.windows, .linux]))],
                path: "Sources/Nearby"),
        .testTarget(name: "NearbyTests", dependencies: ["Nearby"], path: "Tests/NearbyTests")
    ]
)
