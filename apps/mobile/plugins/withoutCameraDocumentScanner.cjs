const { AndroidConfig, withAndroidManifest, withGradleProperties } = require("expo/config-plugins");

const ML_KIT_DEPENDENCIES = "com.google.mlkit.vision.DEPENDENCIES";

// expo-camera's Android document scanner is Google's ML Kit, through Play services
// (section 10.1 of .noli-port/PORT-PLAN.md). Its plugin has no option for it; this property is
// the one its build.gradle reads. The app never scans documents.
module.exports = function withoutCameraDocumentScanner(config) {
  config = withGradleProperties(config, (nextConfig) => {
    nextConfig.modResults = AndroidConfig.BuildProperties.updateAndroidBuildProperty(
      nextConfig.modResults,
      "expo.camera.document-scanner-enabled",
      "false",
    );
    return nextConfig;
  });
  // Its library manifest still asks Play services to download the barcode model at install.
  return withAndroidManifest(config, (nextConfig) => {
    const manifest = AndroidConfig.Manifest.ensureToolsAvailable(nextConfig.modResults);
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    application["meta-data"] = [
      ...(application["meta-data"] ?? []).filter(
        (item) => item.$["android:name"] !== ML_KIT_DEPENDENCIES,
      ),
      { $: { "android:name": ML_KIT_DEPENDENCIES, "tools:node": "remove" } },
    ];
    nextConfig.modResults = manifest;
    return nextConfig;
  });
};
