import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { compareImages, decodePng, encodePng } from "./lib/screenshot-diff";

/**
 * Compares a directory of screenshots with its baselines, file by file.
 * Fails on any differing pixel, a size change, a missing
 * screenshot or one without a baseline.
 *
 *   bun scripts/compare-screenshots.ts <baselines dir> <actual dir> [--diff <dir>]
 *
 * With --complete, checks instead that a capture directory holds exactly the
 * sections a gallery flow names (its `NAME:` values), each a readable PNG:
 * the precondition for replacing baselines with it.
 *
 *   bun scripts/compare-screenshots.ts --complete <actual dir> <flow file>
 */
function complete(actual: string, flow: string): number {
  const names = [...readFileSync(flow, "utf8").matchAll(/\bNAME:\s*([\w-]+)/g)]
    .map((match) => `${match[1]}.png`)
    .sort();
  const got = readdirSync(actual)
    .filter((name) => name.endsWith(".png"))
    .sort();
  const problems: string[] = [];
  if (names.length === 0) problems.push(`${flow} names no sections`);
  for (const name of names.filter((file) => !got.includes(file))) {
    problems.push(`${actual}: ${name} was not captured`);
  }
  for (const name of got.filter((file) => !names.includes(file))) {
    problems.push(`${actual}: ${name} is not a section of ${flow}`);
  }
  for (const name of got.filter((file) => names.includes(file))) {
    try {
      decodePng(readFileSync(path.join(actual, name)));
    } catch (error) {
      problems.push(`${actual}: ${name}: ${(error as Error).message}`);
    }
  }
  for (const problem of problems) console.error(problem);
  return problems.length === 0 ? 0 : 1;
}

function main(args: string[]): number {
  if (args[0] === "--complete") {
    if (!args[1] || !args[2]) {
      console.error("usage: compare-screenshots.ts --complete <actual dir> <flow file>");
      return 2;
    }
    return complete(args[1], args[2]);
  }
  const [baselines, actual] = args;
  const diffIndex = args.indexOf("--diff");
  const diffDir = diffIndex >= 0 ? args[diffIndex + 1] : undefined;
  if (!baselines || !actual || (diffIndex >= 0 && !diffDir)) {
    console.error("usage: compare-screenshots.ts <baselines dir> <actual dir> [--diff <dir>]");
    return 2;
  }
  const pngs = (dir: string) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".png"))
      .sort();
  const expected = pngs(baselines);
  const got = pngs(actual);
  const failures: string[] = [];
  for (const name of got.filter((file) => !expected.includes(file))) {
    failures.push(`${name}: no baseline in ${baselines}`);
  }
  for (const name of expected) {
    if (!got.includes(name)) {
      failures.push(`${name}: not captured`);
      continue;
    }
    try {
      const result = compareImages(
        decodePng(readFileSync(path.join(baselines, name))),
        decodePng(readFileSync(path.join(actual, name))),
      );
      if (result.differing === 0) {
        console.log(`${name}: identical`);
        continue;
      }
      failures.push(`${name}: ${result.differing} of ${result.total} pixels differ`);
      if (diffDir) {
        mkdirSync(diffDir, { recursive: true });
        writeFileSync(path.join(diffDir, name), encodePng(result.diff));
      }
    } catch (error) {
      failures.push(`${name}: ${(error as Error).message}`);
    }
  }
  for (const failure of failures) console.error(failure);
  return failures.length === 0 ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
