const fs = require("node:fs");
const path = require("node:path");
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

// Paired machines are reached only over Noli Mesh, on the phone's own loopback listeners, so
// cleartext goes to 127.0.0.1 alone and user-installed CAs are not trusted (section 5.6 of
// .noli-port/PORT-PLAN.md). iOS needs no key for this: ATS already allows loopback.
const NETWORK_SECURITY_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">127.0.0.1</domain>
  </domain-config>
</network-security-config>
`;

// Debug builds load their bundle from Metro on the development machine, as upstream's did.
const DEBUG_NETWORK_SECURITY_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
</network-security-config>
`;

function withNetworkSecurityConfigManifest(config) {
  return withAndroidManifest(config, (nextConfig) => {
    const application = nextConfig.modResults.manifest.application?.[0];

    if (application == null) {
      throw new Error(
        "AndroidManifest.xml is missing the application element required for network security configuration.",
      );
    }

    application.$ ??= {};
    application.$["android:networkSecurityConfig"] = "@xml/network_security_config";

    return nextConfig;
  });
}

function withNetworkSecurityConfigResource(config) {
  return withDangerousMod(config, [
    "android",
    async (config) => {
      for (const [sourceSet, xml] of [
        ["main", NETWORK_SECURITY_CONFIG],
        ["debug", DEBUG_NETWORK_SECURITY_CONFIG],
      ]) {
        const xmlDir = path.join(
          config.modRequest.platformProjectRoot,
          "app",
          "src",
          sourceSet,
          "res",
          "xml",
        );
        fs.mkdirSync(xmlDir, { recursive: true });
        fs.writeFileSync(path.join(xmlDir, "network_security_config.xml"), xml);
      }
      return config;
    },
  ]);
}

module.exports = function withAndroidNetworkSecurityConfig(config) {
  return withNetworkSecurityConfigResource(withNetworkSecurityConfigManifest(config));
};
