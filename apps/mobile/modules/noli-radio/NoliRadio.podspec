# The noli-radio local Expo module: the radio's stream
# player (its own fetch, AudioFileStream/AVAudioConverter decoder and
# AVAudioEngine output; formats the decoder cannot read fail, never AVPlayer),
# Now Playing and remote commands, audio session handling and
# the PCM tap the braille oscilloscope reads. No third-party code.
Pod::Spec.new do |s|
  s.name           = 'NoliRadio'
  s.version        = '0.2.0'
  s.summary        = 'Noli radio: background playback, Now Playing, remote commands and a PCM tap'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.license        = 'MIT'
  s.author         = 'Noli'
  s.platforms      = { ios: '18.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MelonSmasher/noli-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = 'ios/*.swift'
  s.frameworks = 'AVFoundation', 'MediaPlayer', 'AudioToolbox'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
  }

  # Hosted unit tests (remote commands, Now Playing, interruptions, the tap)
  # on generated local files, and the decoder's levels from known tones, no
  # network: plugins/withNoliRadioTests.cjs.
  s.app_spec 'TestHost' do |app|
    app.source_files = 'ios/TestHost/*.swift'
    app.info_plist = {
      'UIApplicationSceneManifest' => { 'UIApplicationSupportsMultipleScenes' => false },
      'UIBackgroundModes' => ['audio'],
    }
    app.libraries = 'c++'
    app.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.radio-tests' }
  end

  s.test_spec 'Tests' do |test|
    test.source_files = 'ios/Tests/*.swift'
    test.resources = ['ios/Tests/*.mp3', 'ios/Tests/*.ogg', 'ios/Tests/*.opus']
    test.requires_app_host = true
    test.app_host_name = 'NoliRadio/TestHost'
    test.dependency 'NoliRadio/TestHost'
    test.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.radio-tests.xctest' }
    test.libraries = 'c++'
  end
end
