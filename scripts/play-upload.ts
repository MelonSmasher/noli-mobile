import { main } from "./lib/play-upload";

process.exitCode = await main(process.argv.slice(2));
