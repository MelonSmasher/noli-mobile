import { main } from "./lib/bundle-exclusions";

process.exitCode = main(process.argv.slice(2));
