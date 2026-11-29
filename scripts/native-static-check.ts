import { LANGUAGES, type Language, main } from "./lib/native-static-check";
import { PROJECT_ROOT } from "./lib/process";

// bun scripts/native-static-check.ts [swift|kotlin]...  (default: both)
const args = process.argv.slice(2);
const unknown = args.filter((arg) => !(LANGUAGES as readonly string[]).includes(arg));
if (unknown.length > 0) {
  console.error(
    `usage: native-static-check.ts [${LANGUAGES.join("|")}]... (unknown: ${unknown.join(" ")})`,
  );
  process.exitCode = 2;
} else {
  process.exitCode = main(
    PROJECT_ROOT,
    undefined,
    args.length > 0 ? (args as Language[]) : LANGUAGES,
  );
}
