import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import { MAESTRO_VERSION } from "../e2e/maestro/passes.mts";

const APP = NodePath.resolve(import.meta.dirname, "..");
const CI = NodePath.resolve(APP, "../../.github/workflows/ci.yml");

/** A module's Gradle project, as Expo's autolinking names it from its package name. */
function gradleProject(module: string): string {
  const manifest = NodePath.join(APP, "modules", module, "package.json");
  if (!NodeFS.existsSync(manifest)) return module;
  const { name } = JSON.parse(NodeFS.readFileSync(manifest, "utf8")) as { name: string };
  return name.replace(/^@/, "").replace(/\W+/g, "-");
}

/** The promotion's manual gate whose label starts with `label`. */
function manualGate(label: string): string {
  const line = NodeFS.readFileSync(CI, "utf8")
    .split("\n")
    .find((candidate) => candidate.includes(`- [ ] **${label}`));
  expect(line).toBeDefined();
  return line!;
}

/** The development build's native test step, up to the next step, with its comments dropped. */
function nativeTestStep(): string {
  const workflow = NodeFS.readFileSync(CI, "utf8");
  const start = workflow.indexOf("- name: Native module unit tests");
  expect(start).toBeGreaterThan(-1);
  const end = workflow.indexOf("- name:", start + 1);
  return workflow
    .slice(start, end === -1 ? undefined : end)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

it("runs every native module's JVM tests in CI", () => {
  const modules = NodeFS.readdirSync(NodePath.join(APP, "modules"));
  const step = nativeTestStep();
  expect(step).toContain("if: matrix.variant == 'development'");

  const withTests = modules.filter((module) =>
    NodeFS.existsSync(NodePath.join(APP, "modules", module, "android/src/test")),
  );
  const tasks = [...step.matchAll(/:([\w-]+):testDebugUnitTest/g)].map((match) => match[1]);
  expect(withTests.length).toBeGreaterThan(0);
  expect(tasks.toSorted()).toEqual(withTests.map(gradleProject).toSorted());

  // A module's own JVM test project, outside the app's Gradle build.
  for (const module of modules.filter((name) =>
    NodeFS.existsSync(NodePath.join(APP, "modules", name, "tests/run-android.sh")),
  )) {
    expect(step).toContain(`../modules/${module}/tests/run-android.sh`);
  }
});

it("lists every native test suite nothing runs as a manual gate", () => {
  const modules = NodeFS.readdirSync(NodePath.join(APP, "modules"));
  const exists = (module: string, path: string) =>
    NodeFS.existsSync(NodePath.join(APP, "modules", module, path));

  const instrumented = manualGate("Android instrumented module tests");
  const projects = [...instrumented.matchAll(/:([\w-]+):connectedDebugAndroidTest/g)].map(
    (match) => match[1],
  );
  expect(projects.toSorted()).toEqual(
    modules
      .filter((module) => exists(module, "android/src/androidTest"))
      .map(gradleProject)
      .toSorted(),
  );

  const ios = manualGate("Native module tests on iOS");
  for (const module of modules) {
    for (const script of ["scripts/ios-tests.sh", "tests/run-ios.sh"]) {
      if (exists(module, script)) expect(ios).toContain(`modules/${module}/${script}`);
    }
    for (const podspec of NodeFS.readdirSync(NodePath.join(APP, "modules", module))) {
      if (!podspec.endsWith(".podspec")) continue;
      const spec = NodeFS.readFileSync(NodePath.join(APP, "modules", module, podspec), "utf8");
      if (spec.includes("test_spec")) expect(ios).toContain(podspec.replace(/\.podspec$/, ""));
    }
  }
});

it("blocks Gradle's plugin portal before the Android build first runs Gradle", () => {
  const workflow = NodeFS.readFileSync(CI, "utf8");
  const block = workflow.indexOf("- name: Block Gradle's plugin portal");
  expect(block).toBeGreaterThan(-1);
  expect(block).toBeLessThan(workflow.indexOf("./gradlew"));
  const step = workflow.slice(block, workflow.indexOf("- name:", block + 1));
  expect(step).toContain("0.0.0.0 plugins.gradle.org plugins-artifacts.gradle.org");
  expect(step).toContain(":: plugins.gradle.org plugins-artifacts.gradle.org");
  // And it checks the portal no longer answers.
  expect(step).toContain("https://plugins.gradle.org/m2/");
});

it("runs the Maestro flows on the development build, with the Maestro they are written for", () => {
  const workflow = NodeFS.readFileSync(CI, "utf8");
  const start = workflow.indexOf("  maestro-android:");
  expect(start).toBeGreaterThan(-1);
  const job = workflow.slice(start, workflow.indexOf("\n  # ", start + 1));
  expect(job).toContain("needs: build-android");
  expect(job).toContain(`MAESTRO_VERSION: "${MAESTRO_VERSION}"`);
  expect(job).toMatch(/MAESTRO_SHA256: [0-9a-f]{64}/);
  expect(job).toContain("name: android-development");
  expect(job).toContain("node apps/mobile/e2e/maestro/android.mts");
  expect(manualGate("Maestro flows on the iOS Simulator")).toContain(
    "node apps/mobile/e2e/maestro/ios.mts",
  );
});

it("draws the iOS diff harness's chrome faces from the files the app bundles", () => {
  const bundled = [
    ...NodeFS.readFileSync(NodePath.join(APP, "app.config.ts"), "utf8").matchAll(
      /"@expo-google-fonts\/jetbrains-mono\/([^"]+\.ttf)"/g,
    ),
  ].map((match) => match[1]!);
  const harness = [
    ...NodeFS.readFileSync(
      NodePath.join(APP, "modules/noli-review-diff/tests/run-ios.sh"),
      "utf8",
    ).matchAll(/\$fonts\/([^:"]+\.ttf)/g),
  ].map((match) => match[1]!);
  expect(bundled.length).toBeGreaterThan(0);
  expect(harness.toSorted()).toEqual(bundled.toSorted());
  for (const file of bundled) {
    expect(
      NodeFS.existsSync(NodePath.join(APP, "node_modules/@expo-google-fonts/jetbrains-mono", file)),
      file,
    ).toBe(true);
  }
});
