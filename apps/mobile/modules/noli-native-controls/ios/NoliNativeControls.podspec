Pod::Spec.new do |s|
  s.name           = 'NoliNativeControls'
  s.version        = '1.0.0'
  s.summary        = 'Native UIKit controls for Noli mobile.'
  s.description    = 'UIKit-backed controls that match native iOS navigation chrome.'
  s.author         = 'MelonSmasher'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.platforms      = {
    :ios => '18.0',
  }
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
  s.resource_bundles = { 'NoliNativeControlIcons' => ['Resources/Icons/pull-request*.png', 'Resources/Icons/issue*.png'] }
  s.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
end
