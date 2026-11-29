import { main } from "./lib/dependency-pins";
import { PROJECT_ROOT } from "./lib/process";

process.exitCode = main(PROJECT_ROOT);
