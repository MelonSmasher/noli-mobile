# The noli-vault local Expo module: the cache keys in the
# Keychain, the SQLCipher keying extension for expo-sqlite's database, and the
# sealed attachment files. The keys never leave native code.
Pod::Spec.new do |s|
  s.name           = 'NoliVault'
  s.version        = '0.1.0'
  s.summary        = 'Noli cache vault: Keychain-held cache keys, SQLCipher keying and sealed attachment files'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.license        = 'MIT'
  s.author         = 'Noli'
  s.platforms      = { ios: '17.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MelonSmasher/noli-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # noli_vault_sqlite.c calls expo-sqlite's SQLCipher (exsqlite3_key_v2 and
  # friends), linked from its static framework. Without `useSQLCipher` the
  # symbol is missing and the app fails to link.
  s.dependency 'ExpoSQLite'

  s.source_files = 'ios/*.swift', 'common/*.{c,h}'
  s.public_header_files = 'common/*.h'
  s.frameworks = 'Security'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
  }

  # Hosted unit tests against expo-sqlite's SQLCipher and the simulator's
  # Keychain: `xcodebuild test -scheme NoliVault-Unit-Tests` (README).
  s.app_spec 'TestHost' do |app|
    app.source_files = 'ios/TestHost/*.swift'
    app.info_plist = { 'UIApplicationSceneManifest' => { 'UIApplicationSupportsMultipleScenes' => false } }
    app.libraries = 'c++'
    app.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.vault-tests' }
  end

  s.test_spec 'Tests' do |test|
    test.source_files = 'ios/Tests/*.swift'
    test.requires_app_host = true
    test.app_host_name = 'NoliVault/TestHost'
    test.dependency 'NoliVault/TestHost'
    test.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.vault-tests.xctest' }
    test.libraries = 'c++'
  end
end
