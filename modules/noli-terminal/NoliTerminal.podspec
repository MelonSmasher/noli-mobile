# The noli-terminal local Expo module: the shared C++ core
# (cpp/TerminalCore.{h,cpp}) over upstream libghostty-vt, an Objective-C++
# bridge for Swift, and a CoreText/CoreGraphics view that draws it.
# libghostty-vt is GhosttyVt.xcframework, a static library per slice built
# reproducibly from ghostty-org/ghostty (vendor/libghostty-vt); pod install
# fails without it rather than build a different library.
ghostty_vt = File.join('vendor', 'libghostty-vt')
unless File.file?(File.join(__dir__, ghostty_vt, 'apple', 'GhosttyVt.xcframework', 'Info.plist'))
  raise "NoliTerminal: #{File.join(__dir__, ghostty_vt)} has no apple/GhosttyVt.xcframework."
end

Pod::Spec.new do |s|
  s.name           = 'NoliTerminal'
  s.version        = '0.1.0'
  s.summary        = 'Noli remote terminal: libghostty-vt core, predictive-echo overlay, CoreText view'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.license        = 'MIT'
  s.author         = 'Noli'
  s.platforms      = { ios: '17.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MelonSmasher/noli-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = 'ios/*.{h,m,mm,swift}', 'cpp/*.{h,cpp}'
  # Swift sees the Objective-C bridge only: the C++ header stays out of the
  # module's umbrella, which Swift imports as C.
  s.public_header_files = 'ios/NoliTerminalCore.h'
  s.private_header_files = 'cpp/*.h'
  # The only vendored library of this pod, so CocoaPods' XCFramework
  # intermediates directory (rsync --delete per pod) holds GhosttyVt alone.
  s.vendored_frameworks = File.join(ghostty_vt, 'apple', 'GhosttyVt.xcframework')
  s.frameworks = 'CoreText', 'CoreGraphics', 'QuartzCore', 'UIKit'
  s.libraries = 'c++'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'CLANG_CXX_LIBRARY' => 'libc++',
    'HEADER_SEARCH_PATHS' => "$(inherited) \"$(PODS_TARGET_SRCROOT)/#{ghostty_vt}/include\"",
  }

  # Hosted unit and performance tests against the real library, run by the
  # `NoliTerminal-Unit-Tests` scheme (README: Native terminal).
  s.app_spec 'TestHost' do |app|
    app.source_files = 'ios/TestHost/*.swift'
    app.info_plist = { 'UIApplicationSceneManifest' => { 'UIApplicationSupportsMultipleScenes' => false } }
    app.libraries = 'c++'
    app.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.terminal-tests' }
  end

  s.test_spec 'Tests' do |test|
    test.source_files = 'ios/Tests/*.swift'
    test.requires_app_host = true
    test.app_host_name = 'NoliTerminal/TestHost'
    test.dependency 'NoliTerminal/TestHost'
    test.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.terminal-tests.xctest' }
    # The test bundle links the React Native static libraries behind
    # ExpoModulesCore, which need the C++ standard library.
    test.libraries = 'c++'
  end
end
