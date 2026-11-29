Pod::Spec.new do |s|
  s.name           = 'NoliFrameMeter'
  s.version        = '1.0.0'
  s.summary        = 'Development and preview builds only: counts presented frames for perf runs'
  s.description    = 'A CADisplayLink frame counter for the timeline stress screen. Production builds exclude it from autolinking (plugins/withFrameMeterGate.cjs).'
  s.license        = 'MIT'
  s.author         = 'Noli'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.platforms      = { :ios => '17.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MelonSmasher/noli-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = '**/*.swift'
end
