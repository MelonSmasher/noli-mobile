import { main } from "./lib/contracts-provenance";
import { PROJECT_ROOT } from "./lib/process";

process.exitCode = await main(PROJECT_ROOT, process.argv.slice(2));
