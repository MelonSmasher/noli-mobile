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
