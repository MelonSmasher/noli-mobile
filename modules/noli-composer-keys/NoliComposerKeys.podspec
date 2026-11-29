# The noli-composer-keys local Expo module: the composer's
# hardware-keyboard Return chords as UIKeyCommands on a wrapper view.
Pod::Spec.new do |s|
  s.name           = 'NoliComposerKeys'
  s.version        = '0.1.0'
  s.summary        = 'Hardware-keyboard send, alternate send and steer commands for the Noli composer'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.license        = 'MIT'
  s.author         = 'Noli'
  s.platforms      = { ios: '17.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MelonSmasher/noli-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = 'ios/*.swift'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
  }
end
