import { main } from "./lib/third-party-licences";

process.exitCode = main(process.argv.slice(2));
