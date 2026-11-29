import { main } from "./lib/native-client";

process.exitCode = main(process.argv.slice(2));
