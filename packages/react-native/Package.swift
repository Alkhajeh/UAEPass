// swift-tools-version: 6.0
import PackageDescription

// Paths are relative to React Native's generated SwiftPM autolinking directory.
let package = Package(
    name: "UaePassReactNative",
    platforms: [.iOS("15.1")],
    products: [.library(name: "UaePassReactNative", targets: ["UaePassReactNative"])],
    dependencies: [
        .package(name: "ReactNative", path: "../../../../xcframeworks"),
        .package(name: "React-GeneratedCode", path: "../../../ios"),
    ],
    targets: [
        .target(
            name: "UaePassReactNative",
            dependencies: [
                .product(name: "ReactHeaders", package: "ReactNative"),
                .product(name: "ReactNativeHeaders", package: "ReactNative"),
                .product(name: "ReactNativeDependenciesHeaders", package: "ReactNative"),
                .product(name: "ReactAppHeaders", package: "React-GeneratedCode"),
            ],
            path: "ios",
            publicHeadersPath: ".",
            cxxSettings: [.define("RCT_NEW_ARCH_ENABLED", to: "1")],
            linkerSettings: [.linkedFramework("WebKit"), .linkedFramework("Security")]
        )
    ],
    cxxLanguageStandard: .cxx20
)
