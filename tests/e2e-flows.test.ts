/** @jest-environment node */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { loadAll } from "js-yaml";

const E2E = path.resolve(__dirname, "..", "e2e");

/** Path into a flow, for messages: `commands[3].runFlow.commands[0]`. */
interface LaunchApp {
  readonly at: string;
  readonly value: unknown;
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Every launchApp in a Maestro flow file: the config document's hooks
 * (onFlowStart/onFlowComplete) and the command list, recursing into any
 * nested `commands` (runFlow, repeat, retry and their conditional forms).
 */
function launchApps(text: string): LaunchApp[] {
  const found: LaunchApp[] = [];
  const visitCommands = (commands: unknown, at: string) => {
    if (!Array.isArray(commands)) return;
    commands.forEach((command, index) => {
      const here = `${at}[${index}]`;
      if (command === "launchApp") {
        found.push({ at: `${here}.launchApp`, value: null });
        return;
      }
      if (!isMap(command)) return;
      for (const [name, value] of Object.entries(command)) {
        if (name === "launchApp") found.push({ at: `${here}.launchApp`, value });
        else visitNested(value, `${here}.${name}`);
      }
    });
  };
  const visitNested = (value: unknown, at: string) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => visitNested(item, `${at}[${index}]`));
      return;
    }
    if (!isMap(value)) return;
    for (const [key, inner] of Object.entries(value)) {
      if (key === "commands") visitCommands(inner, `${at}.commands`);
      else visitNested(inner, `${at}.${key}`);
    }
  };
  for (const [index, document] of loadAll(text).entries()) {
    if (Array.isArray(document)) visitCommands(document, `document${index}`);
    else if (isMap(document)) {
      visitCommands(document.onFlowStart, `document${index}.onFlowStart`);
      visitCommands(document.onFlowComplete, `document${index}.onFlowComplete`);
    }
  }
  return found;
}

/** Whether a launchApp sets a permission map that is empty or has no `all` key. */
function hasExplicitPermissions(value: unknown): boolean {
  if (!isMap(value) || !isMap(value.permissions)) return false;
  return !Object.keys(value.permissions).some((key) => key.trim().toLowerCase() === "all");
}

const LAUNCHES = readdirSync(E2E, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".yaml"))
  .flatMap((file) =>
    launchApps(readFileSync(path.join(E2E, file), "utf8")).map(
      (launch) => [`${file} ${launch.at}`, launch.value] as const,
    ),
  );

describe("Maestro launchApp", () => {
  it("has flows to check", () => {
    expect(LAUNCHES.length).toBeGreaterThan(0);
  });

  // Without a permission map Maestro applies `all: allow`, and on Android it
  // pulls the whole installed APK (over 150 MB) to read its permissions. That
  // bulk transfer dropped the CI emulator's adb transport under load.
  it.each(LAUNCHES)("%s sets a permission map without `all`", (_where, value) => {
    expect(hasExplicitPermissions(value)).toBe(true);
  });
});

describe("the launchApp guard itself", () => {
  const judge = (commands: string) =>
    launchApps(`appId: x\n---\n${commands}`).map((launch) => [
      launch.at,
      hasExplicitPermissions(launch.value),
    ]);

  it.each([
    ["bare launchApp", "- launchApp", false],
    ["launchApp with an app id", "- launchApp: codes.noli.mobile", false],
    ["options without permissions", "- launchApp:\n    stopApp: true", false],
    ["an empty map", "- launchApp:\n    permissions: {}", true],
    ["an explicit permission", "- launchApp:\n    permissions:\n      notifications: deny", true],
    ["all: allow", "- launchApp:\n    permissions:\n      all: allow", false],
    ['a quoted "all" key', '- launchApp:\n    permissions:\n      "all": allow', false],
    ["all: allow inline", "- launchApp: { permissions: { all: allow } }", false],
    ["an empty inline map", "- launchApp: { permissions: {} }", true],
    [
      "a trailing comment on launchApp:",
      "- launchApp: # cold start\n    permissions: {}\n    stopApp: true",
      true,
    ],
    [
      "a comment after permissions: over a block map",
      "- launchApp:\n    permissions: # grant one\n      notifications: allow",
      true,
    ],
    ["a commented-out empty map", "- launchApp:\n    # permissions: {}\n    stopApp: true", false],
    ["permissions: null", "- launchApp:\n    permissions:\n    stopApp: true", false],
  ])("judges %s", (_name, commands, ok) => {
    expect(judge(commands)).toEqual([["document1[0].launchApp", ok]]);
  });

  it("finds launchApp nested in runFlow, repeat and retry commands and in hooks", () => {
    const flow = [
      "appId: x",
      "onFlowStart:",
      "  - launchApp",
      "---",
      "- runFlow:",
      "    when:",
      "      platform: Android",
      "    commands:",
      "      - launchApp:",
      "          stopApp: true",
      "- repeat:",
      "    times: 2",
      "    commands:",
      "      - retry:",
      "          maxRetries: 1",
      "          commands:",
      "            - launchApp: { permissions: {} }",
    ].join("\n");
    expect(launchApps(flow).map((launch) => launch.at)).toEqual([
      "document0.onFlowStart[0].launchApp",
      "document1[0].runFlow.commands[0].launchApp",
      "document1[1].repeat.commands[0].retry.commands[0].launchApp",
    ]);
  });
});
