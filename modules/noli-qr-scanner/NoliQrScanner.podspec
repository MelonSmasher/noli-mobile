# The noli-qr-scanner local Expo module: the camera
# permission and a QR-reading camera view for pairing codes, on
# AVCaptureMetadataOutput (no third-party code).
Pod::Spec.new do |s|
  s.name           = 'NoliQrScanner'
  s.version        = '0.1.0'
  s.summary        = 'On-device QR scanning for Noli pairing codes'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.license        = 'MIT'
  s.author         = 'Noli'
  s.platforms      = { ios: '17.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MelonSmasher/noli-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = 'ios/*.swift'
  s.frameworks = 'AVFoundation'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
  }

  # Hosted unit tests, run by the `NoliQrScanner-Unit-Tests` scheme
  # (README: QR scanner).
  s.app_spec 'TestHost' do |app|
    app.source_files = 'ios/TestHost/*.swift'
    app.info_plist = { 'UIApplicationSceneManifest' => { 'UIApplicationSupportsMultipleScenes' => false } }
    # The host links the React Native static libraries behind ExpoModulesCore.
    app.libraries = 'c++'
    app.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.qrscanner-tests' }
  end

  s.test_spec 'Tests' do |test|
    test.source_files = 'ios/Tests/*.swift'
    # The pairing hint as noli's producer encodes it, shared with the Android tests.
    test.resources = 'fixtures/*'
    test.frameworks = 'CoreImage'
    test.requires_app_host = true
    test.app_host_name = 'NoliQrScanner/TestHost'
    test.dependency 'NoliQrScanner/TestHost'
    test.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.qrscanner-tests.xctest' }
    # The test bundle links the React Native static libraries behind
    # ExpoModulesCore, which need the C++ standard library.
    test.libraries = 'c++'
  end
end
