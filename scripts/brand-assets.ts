import { main } from "./lib/brand-assets";
import { PROJECT_ROOT } from "./lib/process";

process.exitCode = main(PROJECT_ROOT, process.argv.slice(2));
