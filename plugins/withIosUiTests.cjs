// @ts-check
const fs = require("node:fs");
const path = require("node:path");

const { IOSConfig, withFinalizedMod, withXcodeProject } = require("expo/config-plugins");

const TARGET = "NoliUITests";
/** Copied from plugins/ios-ui-tests. */
const COPIED_SOURCES = [
  "NoliSmokeUITests.swift",
  "NoliNavMapUITests.swift",
  "NoliMeshUITests.swift",
  "NoliAccessibilityUITests.swift",
];
/** Written at prebuild: the build variant's deep-link scheme for the nav-map test. */
const CONFIG_SOURCE = "NoliUITestConfig.swift";
const SOURCES = [...COPIED_SOURCES, CONFIG_SOURCE];
const SOURCE_DIR = path.join(__dirname, "ios-ui-tests");
/** @param {string} value */
const quote = (value) => `"${value}"`;

/**
 * Adds the XCUITest target that runs the smoke and nav-map flows on a USB
 * iPhone, where Maestro cannot drive the app, and a shared NoliUITests scheme
 * for `xcodebuild test -scheme NoliUITests`. Sources live in plugins/ios-ui-tests
 * and are copied on every prebuild; ios/ stays generated output.
 *
 * @type {import("expo/config-plugins").ConfigPlugin<{ deploymentTarget: string }>}
 */
function withIosUiTests(config, { deploymentTarget }) {
  /** @type {{ target: string, app: string, appName: string } | null} */
  let ids = null;

  config = withXcodeProject(config, (modConfig) => {
    const project = modConfig.modResults;
    const app = project.getFirstTarget();
    const appName = app.firstTarget.name.replace(/^"|"$/g, "");
    const bundleIdentifier = modConfig.ios?.bundleIdentifier;
    if (!bundleIdentifier) throw new Error("withIosUiTests needs ios.bundleIdentifier.");

    const target = project.addTarget(
      TARGET,
      "unit_test_bundle",
      TARGET,
      `${bundleIdentifier}.uitests`,
    );
    const nativeTarget = project.pbxNativeTargetSection()[target.uuid];
    nativeTarget.productType = quote("com.apple.product-type.bundle.ui-testing");

    // addTarget names the product after the target and also lists it as a build
    // file; a UI-test bundle is NoliUITests.xctest and is never a build input.
    const productRef = nativeTarget.productReference;
    const product = `${TARGET}.xctest`;
    const fileRefs = project.pbxFileReferenceSection();
    fileRefs[productRef] = {
      isa: "PBXFileReference",
      explicitFileType: "wrapper.cfbundle",
      includeInIndex: 0,
      path: product,
      sourceTree: "BUILT_PRODUCTS_DIR",
    };
    fileRefs[`${productRef}_comment`] = product;
    const products = project.pbxGroupByName("Products");
    for (const child of products?.children ?? []) {
      if (child.value === productRef) child.comment = product;
    }
    const buildFiles = project.pbxBuildFileSection();
    for (const key of Object.keys(buildFiles)) {
      if (buildFiles[key]?.fileRef === productRef) {
        delete buildFiles[key];
        delete buildFiles[`${key}_comment`];
      }
    }

    const group = project.addPbxGroup(SOURCES, TARGET, TARGET);
    project.getPBXGroupByKey(project.getFirstProject().firstProject.mainGroup).children.push({
      value: group.uuid,
      comment: TARGET,
    });
    project.addBuildPhase(SOURCES, "PBXSourcesBuildPhase", "Sources", target.uuid);
    project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
    project.addTargetDependency(target.uuid, [app.uuid]);
    project.addTargetAttribute("CreatedOnToolsVersion", "27.0", { uuid: target.uuid });
    project.addTargetAttribute("TestTargetID", app.uuid, { uuid: target.uuid });

    const team = modConfig.ios?.appleTeamId;
    const configurations = project.pbxXCConfigurationList()[nativeTarget.buildConfigurationList];
    const buildConfigurations = project.pbxXCBuildConfigurationSection();
    for (const { value } of configurations.buildConfigurations) {
      const isDebug = buildConfigurations[value].name === "Debug";
      buildConfigurations[value].buildSettings = {
        CLANG_ENABLE_MODULES: "YES",
        CODE_SIGN_STYLE: "Automatic",
        ...(team ? { DEVELOPMENT_TEAM: team } : {}),
        ...(isDebug ? { SWIFT_OPTIMIZATION_LEVEL: quote("-Onone") } : {}),
        GENERATE_INFOPLIST_FILE: "YES",
        IPHONEOS_DEPLOYMENT_TARGET: deploymentTarget,
        LD_RUNPATH_SEARCH_PATHS: quote(
          "$(inherited) @executable_path/Frameworks @loader_path/Frameworks",
        ),
        PRODUCT_BUNDLE_IDENTIFIER: quote(`${bundleIdentifier}.uitests`),
        PRODUCT_NAME: quote("$(TARGET_NAME)"),
        SDKROOT: "iphoneos",
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: quote("1"),
        TEST_TARGET_NAME: quote(appName),
      };
    }
    ids = { target: target.uuid, app: app.uuid, appName };
    return modConfig;
  });

  return withFinalizedMod(config, [
    "ios",
    (modConfig) => {
      if (!ids) throw new Error("withIosUiTests: the Xcode project mod did not run.");
      const iosRoot = modConfig.modRequest.platformProjectRoot;
      const projectName = path.basename(
        IOSConfig.Paths.getXcodeProjectPath(modConfig.modRequest.projectRoot),
        ".xcodeproj",
      );
      fs.mkdirSync(path.join(iosRoot, TARGET), { recursive: true });
      for (const source of COPIED_SOURCES) {
        fs.copyFileSync(path.join(SOURCE_DIR, source), path.join(iosRoot, TARGET, source));
      }
      const linkScheme = [modConfig.scheme ?? []].flat()[0];
      if (!linkScheme) throw new Error("withIosUiTests needs a deep-link scheme (config.scheme).");
      fs.writeFileSync(path.join(iosRoot, TARGET, CONFIG_SOURCE), configSource(linkScheme));
      const schemes = path.join(iosRoot, `${projectName}.xcodeproj`, "xcshareddata", "xcschemes");
      fs.mkdirSync(schemes, { recursive: true });
      fs.writeFileSync(path.join(schemes, `${TARGET}.xcscheme`), scheme(ids, projectName));
      return modConfig;
    },
  ]);
}

/**
 * NoliUITestConfig.swift: the variant's link scheme (noli-dev, noli-preview or
 * noli), which the nav-map UI test opens routes with.
 *
 * @param {string} linkScheme
 */
function configSource(linkScheme) {
  return `// Generated by plugins/withIosUiTests.cjs at prebuild.
enum NoliUITestConfig {
  static let scheme = ${JSON.stringify(linkScheme)}
}
`;
}

/**
 * @param {{ target: string, app: string, appName: string }} ids
 * @param {string} projectName
 */
function scheme(ids, projectName) {
  const container = `container:${projectName}.xcodeproj`;
  /** @type {(id: string, buildable: string, name: string) => string} */
  const reference = (id, buildable, name) => `<BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "${id}"
               BuildableName = "${buildable}"
               BlueprintName = "${name}"
               ReferencedContainer = "${container}">
            </BuildableReference>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "2700"
   version = "1.7">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "NO"
            buildForArchiving = "NO"
            buildForAnalyzing = "NO">
            ${reference(ids.app, `${ids.appName}.app`, ids.appName)}
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "Release"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
         <TestableReference
            skipped = "NO">
            ${reference(ids.target, `${TARGET}.xctest`, TARGET)}
         </TestableReference>
      </Testables>
   </TestAction>
</Scheme>
`;
}

module.exports = Object.assign(withIosUiTests, { TARGET });
