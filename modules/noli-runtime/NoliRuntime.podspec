require 'pathname'

# The noli-runtime local Expo module: Swift adapters over Mesh
# Core's NoliMesh.xcframework and Noli's Rust client facade
# (NoliClientMobile.xcframework). Both come from verified packages under
# vendor/: `bun scripts/mesh-core.ts fetch ios` (pinned by mesh-core.lock.json)
# and `bun scripts/client-mobile.ts fetch` (client-mobile.lock.json). pod
# install fails without them rather than build different libraries.
mesh_core_link = File.join(__dir__, 'vendor', 'mesh-core', 'ios')
unless File.directory?(File.join(mesh_core_link, 'NoliMesh.xcframework'))
  raise "NoliRuntime: #{mesh_core_link} has no NoliMesh.xcframework. Run `bun scripts/mesh-core.ts fetch ios` (README: Native runtime)."
end
# The fetch switches `vendor/mesh-core/ios` (a symlink) atomically between
# verified copies. Resolve it once, so the whole build reads one copy, and
# because CocoaPods does not list files through a symlinked directory.
mesh_core = Pathname.new(File.realpath(mesh_core_link)).relative_path_from(Pathname.new(__dir__)).to_s

client_mobile_link = File.join(__dir__, 'vendor', 'client-mobile')
unless File.directory?(File.join(client_mobile_link, 'NoliClientMobile.xcframework')) &&
       File.file?(File.join(client_mobile_link, 'bindings', 'swift', 'NoliClientMobile.swift'))
  raise "NoliRuntime: #{client_mobile_link} has no NoliClientMobile.xcframework and Swift binding. Run `bun scripts/client-mobile.ts fetch` (README: Native runtime)."
end
# Resolved once, like Mesh Core's.
client_mobile_root = File.realpath(client_mobile_link)
client_mobile = Pathname.new(client_mobile_root).relative_path_from(Pathname.new(__dir__)).to_s
# The facade is linked from the slice for the SDK, not listed in
# vendored_frameworks: CocoaPods copies every vendored library xcframework of
# a pod into one XCFrameworkIntermediates/NoliRuntime directory with
# `rsync --delete`, so a second xcframework's Headers would delete NoliMesh's.
# Its static library leaves noli_mesh_abi_version, noli_mesh_wait_ready and
# noli_mesh_dial to NoliMesh, so the app keeps one Go runtime. The generated
# Swift binding imports the FFI module through its published module map.
client_module = {
  'OTHER_SWIFT_FLAGS' => "$(inherited) -Xcc -fmodule-map-file=\"#{File.join(client_mobile_root, 'bindings', 'swift', 'NoliClientMobileFFI.modulemap')}\"",
}
client_link = {
  'NOLI_CLIENT_MOBILE_SLICE[sdk=iphoneos*]' => 'ios-arm64',
  'NOLI_CLIENT_MOBILE_SLICE[sdk=iphonesimulator*]' => 'ios-arm64-simulator',
  'LIBRARY_SEARCH_PATHS' => "$(inherited) \"#{File.join(client_mobile_root, 'NoliClientMobile.xcframework', '$(NOLI_CLIENT_MOBILE_SLICE)')}\"",
  'OTHER_LDFLAGS' => '$(inherited) -lnoli_client_mobile',
}

Pod::Spec.new do |s|
  s.name           = 'NoliRuntime'
  s.version        = '0.1.0'
  s.summary        = 'Noli mesh runtime: Mesh Core node, Rust client facade, key protector, network and lifecycle hooks'
  s.homepage       = 'https://github.com/MelonSmasher/noli-mobile'
  s.license        = 'MIT'
  s.author         = 'Noli'
  s.platforms      = { ios: '17.0' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/MelonSmasher/noli-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # The binding is compiled as published (never copied into the repo).
  s.source_files = 'ios/*.swift', File.join(client_mobile, 'bindings', 'swift', 'NoliClientMobile.swift')
  # Mesh Core's link rule (manifest `link`): one Go runtime per app, plus
  # CoreFoundation, Security and libresolv.
  s.vendored_frameworks = File.join(mesh_core, 'NoliMesh.xcframework')
  s.frameworks = 'CoreFoundation', 'Security', 'Network'
  s.libraries = 'resolv'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
  }.merge(client_module)
  # The app imports NoliRuntime (so its FFI module) and links the facade.
  s.user_target_xcconfig = client_module.merge(client_link)

  # Hosted unit tests against the real library: run with
  # `bun scripts/ios-runtime-tests.ts` (README: Native runtime).
  s.app_spec 'TestHost' do |app|
    app.source_files = 'ios/TestHost/*.swift'
    app.info_plist = { 'UIApplicationSceneManifest' => { 'UIApplicationSupportsMultipleScenes' => false } }
    app.libraries = 'c++'
    # A bundle id a free Personal Team can register, so the hosted tests can
    # be signed for a USB device (README: Native runtime checks).
    app.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.runtime-tests' }.merge(client_link)
  end

  s.test_spec 'Tests' do |test|
    test.source_files = 'ios/Tests/*.swift'
    test.requires_app_host = true
    test.app_host_name = 'NoliRuntime/TestHost'
    test.dependency 'NoliRuntime/TestHost'
    test.pod_target_xcconfig = { 'PRODUCT_BUNDLE_IDENTIFIER' => 'codes.noli.mobile.runtime-tests.xctest' }.merge(client_module)
    # The test bundle links the React Native static libraries behind
    # ExpoModulesCore, which need the C++ standard library.
    test.libraries = 'c++'
  end
end
