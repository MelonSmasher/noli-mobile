// Regenerates modules/noli-runtime/src/dialect-table.json from the installed
// @melonsmasher/noli-contracts mobile client schema. Run after bumping the
// contracts package: `bun scripts/mobile-dialect.ts`. The Jest test
// modules/noli-runtime/src/dialect.test.ts fails while the table is stale.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { compileDialect } from "../modules/noli-runtime/src/dialect-compile";
import { PROJECT_ROOT } from "./lib/process";

const require = createRequire(import.meta.url);
const text = readFileSync(
  require.resolve("@melonsmasher/noli-contracts/schemas/noli-mobile-client.schema.json"),
  "utf8",
);
const sha256 = createHash("sha256").update(text).digest("hex");
const table = compileDialect(JSON.parse(text), sha256);
const target = join(PROJECT_ROOT, "modules/noli-runtime/src/dialect-table.json");
writeFileSync(target, `${JSON.stringify(table)}\n`);
console.log(`${target}: ${Object.keys(table.walk).length} definitions, schema ${sha256}`);
