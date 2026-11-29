import { main } from "./lib/client-mobile";

process.exitCode = await main(process.argv.slice(2));
