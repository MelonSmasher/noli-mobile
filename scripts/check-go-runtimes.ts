import { main } from "./lib/go-runtimes";

process.exitCode = main(process.argv.slice(2));
