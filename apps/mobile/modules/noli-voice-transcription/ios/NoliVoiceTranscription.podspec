Pod::Spec.new do |s|
  s.name = 'NoliVoiceTranscription'
  s.version = '1.0.0'
  s.summary = 'Local recording conversion for Noli dictation.'
  s.author = 'MelonSmasher'
  s.homepage = 'https://github.com/MelonSmasher/noli-mobile'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.frameworks = 'AudioToolbox'
end
