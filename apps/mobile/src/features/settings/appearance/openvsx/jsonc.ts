// The ESM build: Metro cannot follow the UMD main's wrapped requires ("./impl/format").
import { parse, type ParseError } from "jsonc-parser/lib/esm/main.js";

import { isRecord } from "./palette";

/** Parses JSON with comments and trailing commas; null when it is not a JSON object. */
export function parseJsonc(source: string): Record<string, unknown> | null {
  const errors: ParseError[] = [];
  const value: unknown = parse(source, errors, { allowTrailingComma: true });
  return errors.length === 0 && isRecord(value) ? value : null;
}
