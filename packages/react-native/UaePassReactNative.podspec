require "json"
pkg = JSON.parse(File.read(File.join(__dir__, "package.json")))
Pod::Spec.new do |s|
  s.name = "UaePassReactNative"
  s.version = pkg["version"]
  s.summary = pkg["description"]
  s.homepage = "https://github.com/Alkhajeh/UAEPass"
  s.license = "MIT"
  s.authors = "Alkhajeh"
  s.source = { :git => s.homepage + ".git", :tag => "react-native-v#{s.version}" }
  s.platforms = { :ios => min_ios_version_supported }
  s.source_files = "ios/**/*.{h,mm}"
  s.frameworks = "WebKit", "Security"
  install_modules_dependencies(s)
end
