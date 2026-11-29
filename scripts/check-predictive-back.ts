import { main } from "./lib/predictive-back";

process.exitCode = main(process.argv.slice(2));
