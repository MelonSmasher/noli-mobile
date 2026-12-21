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
  // Config plugins' own hosted tests, such as the share extension's.
  for (const plugin of NodeFS.readdirSync(NodePath.join(APP, "plugins"))) {
    if (NodeFS.existsSync(NodePath.join(APP, "plugins", plugin, "ios-tests.sh"))) {
      expect(ios).toContain(`plugins/${plugin}/ios-tests.sh`);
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

/** The Android build job, with its comments dropped. */
function androidJob(): string {
  const workflow = NodeFS.readFileSync(CI, "utf8");
  const start = workflow.indexOf("\n  build-android:");
  expect(start).toBeGreaterThan(-1);
  const end = workflow.slice(start + 1).search(/\n {2}[\w-]+:\n/);
  return workflow
    .slice(start, end === -1 ? undefined : start + 1 + end)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
}

/** The step of `job` that starts with `head`, up to the next step. */
function step(job: string, head: string): string {
  const start = job.indexOf(head);
  expect(start).toBeGreaterThan(-1);
  const end = job.indexOf("\n      - ", start);
  return job.slice(start, end === -1 ? undefined : end);
}

it("keeps Gradle's downloads between Android builds, saved only by a whole passing master run", () => {
  const job = androidJob();
  const restore = step(job, "- name: Restore Gradle's downloads");
  const save = step(job, "- name: Save Gradle's downloads");
  const prebuild = job.indexOf("- name: Prebuild");
  const upload = job.indexOf("actions/upload-artifact@");
  expect(prebuild).toBeGreaterThan(-1);
  expect(upload).toBeGreaterThan(-1);
  // Plain actions/cache: setup-gradle's default cache is closed source and reports to Gradle.
  expect(restore).toContain("uses: actions/cache/restore@");
  // The save takes this step's key.
  expect(restore).toMatch(/^ +id: gradle-cache$/m);
  expect(save).toContain("uses: actions/cache/save@");
  expect(NodeFS.readFileSync(CI, "utf8")).not.toContain("gradle/actions/setup-gradle");
  // Its key hashes the app's Gradle files, so after Prebuild writes them, and before Gradle runs;
  // every Gradle project the job builds, and the lockfile behind node_modules' own.
  expect(job.indexOf(restore)).toBeGreaterThan(prebuild);
  expect(job.indexOf(restore)).toBeLessThan(job.indexOf("./gradlew"));
  expect(restore).toContain(
    "key: gradle-v1-${{ runner.os }}-${{ matrix.variant }}-${{ hashFiles('pnpm-lock.yaml', 'apps/mobile/package.json', " +
      "'apps/mobile/android/**/*.gradle*', 'apps/mobile/android/gradle.properties', " +
      "'apps/mobile/android/gradle/wrapper/gradle-wrapper.properties', " +
      "'apps/mobile/modules/*/android/**/*.gradle*', 'apps/mobile/modules/*/tests/android/**/*.gradle*', " +
      "'apps/mobile/modules/*/nitrogen/generated/android/*.gradle*') }}",
  );
  // A changed key falls back to the variant's newest entry: a promotion's dependency bump fetches
  // only what changed. Safe, since only a whole passing run saves.
  expect(restore).toMatch(
    /^ +restore-keys: gradle-v1-\$\{\{ runner\.os \}\}-\$\{\{ matrix\.variant \}\}-$/m,
  );
  // The downloads, the same paths both ways (they are part of the cache's version).
  const paths = (text: string) => text.slice(text.indexOf("path: |"), text.indexOf("key:"));
  expect(
    paths(restore)
      .split("\n")
      .map((line) => line.trim()),
  ).toEqual(["path: |", "~/.gradle/caches/modules-2", "~/.gradle/wrapper/dists", ""]);
  expect(paths(save)).toBe(paths(restore));
  // Last, and only from a passing master run that missed: no thin entry from a failed download,
  // no entries from other branches, PRs or tags crowding master's out of the quota.
  const saved =
    /^ +if: success\(\) && steps\.gradle-cache\.outputs\.cache-hit != 'true' && github\.ref == 'refs\/heads\/master'$/m;
  expect(job.indexOf(save)).toBeGreaterThan(job.lastIndexOf("./gradlew"));
  expect(job.indexOf(save)).toBeGreaterThan(upload);
  expect(job.indexOf("\n      - ", job.indexOf(save) + 1)).toBe(-1);
  expect(save).toMatch(saved);
  expect(save).toContain("key: ${{ steps.gradle-cache.outputs.cache-primary-key }}");
  expect(save).not.toContain("if-no-files-found");
  // Gradle's lock files deleted just before, under the same condition: actions/cache's exclusions
  // do not reach into a directory it caches whole.
  const locks = step(job, "- name: Drop Gradle's lock files");
  expect(job.indexOf(locks)).toBeLessThan(job.indexOf(save));
  const afterLocks = job.indexOf("\n      - ", job.indexOf(locks) + 1);
  expect(job.slice(afterLocks).trimStart().startsWith("- name: Save Gradle's downloads")).toBe(
    true,
  );
  expect(locks).toMatch(saved);
  expect(locks).toContain(
    'rm -f "$HOME"/.gradle/caches/modules-2/*.lock "$HOME/.gradle/caches/modules-2/gc.properties"',
  );
  expect(locks).toContain("-name '*.lck' -delete");
  // And says what each run added to the cache, measured from a mark set right after the restore;
  // a report only, which never fails the job and so never stops the save.
  const mark = step(job, "- name: Mark Gradle's restored downloads");
  expect(job.indexOf(mark)).toBeGreaterThan(job.indexOf(restore));
  expect(job.indexOf(mark)).toBeLessThan(job.indexOf("./gradlew"));
  expect(mark).toMatch(/^ +run: touch "\$RUNNER_TEMP\/gradle-restored"$/m);
  const report = step(job, "- name: Gradle's downloads this run");
  expect(report).toMatch(/^ +if: always\(\)$/m);
  expect(report).toMatch(/^ +continue-on-error: true$/m);
  expect(report).toContain('-newer "$RUNNER_TEMP/gradle-restored"');
  expect(report).toContain('dirs=("$home/files-2.1")');
  expect(report).toContain("not measured");
  expect(report).toContain('tee -a "$GITHUB_STEP_SUMMARY"');
  expect(job.indexOf(report)).toBeGreaterThan(job.lastIndexOf("./gradlew"));
  // The upload still fails on missing builds.
  expect(step(job, "- uses: actions/upload-artifact@")).toContain("if-no-files-found: error");
  // One cache only: setup-java's would race it for the same files.
  expect(job).not.toContain("cache: gradle");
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
