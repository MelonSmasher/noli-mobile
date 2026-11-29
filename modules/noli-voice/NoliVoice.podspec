# The noli-voice local Expo module: composer dictation with
# the Speech framework (on-device whenever the session asks for it) fed by an
# AVAudioEngine input tap, and the audio session it shares with the radio.
# No speech model, model runtime or download code; no third-party code.
Pod::Spec.new do |s|
  s.name           = 'NoliVoice'
  s.version        = '0.1.0'
  s.summary        = 'Noli voice input: platform speech recognition for the composer'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.license        = 'MIT'
  s.author         = 'Noli'
  s.platforms      = { ios: '17.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MelonSmasher/noli-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = 'ios/*.swift'
  s.frameworks = 'AVFoundation', 'Speech'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
  }

  # Hosted unit tests: the requests' on-device flag, the audio session the
  # radio shares, and on-device recognition of a recorded sample:
  # plugins/withVoiceInput.cjs.
  s.app_spec 'TestHost' do |app|
    app.source_files = 'ios/TestHost/*.swift'
    app.info_plist = {
      'UIApplicationSceneManifest' => { 'UIApplicationSupportsMultipleScenes' => false },
      'NSMicrophoneUsageDescription' => 'NoliVoice tests record nothing from the microphone.',
      'NSSpeechRecognitionUsageDescription' => 'NoliVoice tests recognize a recorded sample on the device.',
    }
    app.libraries = 'c++'
    app.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.voice-tests' }
  end

  s.test_spec 'Tests' do |test|
    test.source_files = 'ios/Tests/*.swift'
    test.resources = 'ios/Tests/*.m4a'
    test.requires_app_host = true
    test.app_host_name = 'NoliVoice/TestHost'
    test.dependency 'NoliVoice/TestHost'
    test.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.voice-tests.xctest' }
    test.libraries = 'c++'
  end
end
