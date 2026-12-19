const { AndroidConfig, withGradleProperties } = require("expo/config-plugins");

// expo-camera's Android document scanner is Google's ML Kit, through Play services
// (section 10.1 of .noli-port/PORT-PLAN.md). Its plugin has no option for it; this property is
// the one its build.gradle reads. The app never scans documents.
module.exports = function withoutCameraDocumentScanner(config) {
  return withGradleProperties(config, (nextConfig) => {
    nextConfig.modResults = AndroidConfig.BuildProperties.updateAndroidBuildProperty(
      nextConfig.modResults,
      "expo.camera.document-scanner-enabled",
      "false",
    );
    return nextConfig;
  });
};
