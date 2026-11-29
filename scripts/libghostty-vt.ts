import { main } from "./lib/libghostty-vt";

process.exitCode = main(process.argv.slice(2));
