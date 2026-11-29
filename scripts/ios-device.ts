import { main } from "./lib/ios-device";

process.exitCode = main(process.argv.slice(2));
