import { main } from "./lib/prebuild-reproducible";

process.exitCode = main(process.argv.slice(2));
