#!/usr/bin/env bash
# Run from packages/flutter/example. Reuse the resolved graph for the traced build.
set -euo pipefail

args=(
  -workspace ios/Runner.xcworkspace
  -scheme Runner
  -configuration Debug
  -sdk iphoneos
  -destination 'generic/platform=iOS'
  -derivedDataPath "$RUNNER_TEMP/codeql-swift-derived-data"
  -clonedSourcePackagesDirPath "$PWD/build/ios/SourcePackages"
)

case "$1" in
  resolve)
    log="$RUNNER_TEMP/codeql-swift-resolution.log"
    xcodebuild "${args[@]}" -resolvePackageDependencies 2>&1 | tee "$log"
    # SwiftPM can report success even when it picked one of two conflicting paths.
    if grep -Fq 'Conflicting identity for webview_flutter_wkwebview' "$log"; then
      echo '::error::Check the WebView package reference in the Flutter example Xcode project.'
      exit 1
    fi
    ;;
  build)
    # CodeQL needs to observe compilation through the standalone Swift driver.
    xcodebuild "${args[@]}" \
      CODE_SIGNING_REQUIRED=NO CODE_SIGNING_ALLOWED=NO \
      COMPILATION_CACHE_ENABLE_CACHING=NO SWIFT_ENABLE_COMPILE_CACHE=NO \
      SWIFT_USE_INTEGRATED_DRIVER=NO build
    ;;
  *) exit 2 ;;
esac
