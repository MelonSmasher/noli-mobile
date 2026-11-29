import { main } from "./lib/android-device";

process.exitCode = main(process.argv.slice(2));
