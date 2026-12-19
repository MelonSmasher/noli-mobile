Pod::Spec.new do |s|
  s.name           = 'NoliStorage'
  s.version        = '1.0.0'
  s.summary        = 'App-private, backup-excluded storage directory for Noli Mobile'
  s.description    = 'Creates the directory the cache database and attachment files live in and excludes it from backup.'
  s.license        = 'MIT'
  s.author         = 'Noli'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.platforms      = { :ios => '18.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MelonSmasher/noli-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  # ios/Tests and ios/TestHost are the hosted unit tests (scripts/ios-tests.sh), not the app's.
  s.source_files = '*.swift'
end
