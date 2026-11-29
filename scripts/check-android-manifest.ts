import { main } from "./lib/android-manifest";

process.exitCode = main(process.argv.slice(2));
