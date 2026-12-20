import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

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

it("keeps Gradle's downloads between Android builds, with the open-source cache", () => {
  const workflow = NodeFS.readFileSync(CI, "utf8");
  const job = workflow.indexOf("\n  build-android:");
  expect(job).toBeGreaterThan(-1);
  const setup = workflow.indexOf("gradle/actions/setup-gradle@", job);
  expect(setup).toBeGreaterThan(job);
  // Its key hashes the Gradle files, so after Prebuild writes the app's, and before Gradle first runs.
  const prebuild = workflow.indexOf("- name: Prebuild", job);
  expect(prebuild).toBeGreaterThan(job);
  expect(setup).toBeGreaterThan(prebuild);
  expect(setup).toBeLessThan(workflow.indexOf("./gradlew", job));
  const next = workflow.indexOf("\n      - ", setup);
  const step = workflow
    .slice(setup, next === -1 ? undefined : next)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  // MIT: the default provider is closed source and Gradle uses its cache metadata.
  expect(step).toContain("cache-provider: basic");
  // Not only the default branch's runs write: a staging push or dispatch, and a PR's later pushes,
  // reuse their own. A tag's run only reads, since nothing could read what it wrote.
  expect(step).toContain("cache-read-only: ${{ startsWith(github.ref, 'refs/tags/') }}");
  // One cache only: setup-java's would race it for the same files.
  expect(workflow).not.toContain("cache: gradle");
});
