import { installLogHygiene } from "./log-hygiene";

// Imported first by index.ts, so console output is redacted before any app
// module runs.
installLogHygiene();
