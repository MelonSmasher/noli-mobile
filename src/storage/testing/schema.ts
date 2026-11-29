import { readFileSync } from "node:fs";

import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";

/**
 * Validates values against a definition of the pinned contract's
 * `noli-client.schema.json`, the schema the TypeScript types are generated
 * from, so test fixtures are wire payloads and not just type-checked objects.
 */
export function contractValidator(definition: string): ValidateFunction {
  const schema = JSON.parse(
    readFileSync(
      require.resolve("@melonsmasher/noli-contracts/schemas/noli-client.schema.json"),
      "utf8",
    ),
  ) as object;
  // Integer formats (uint64, ...) are schemars annotations; JSON Schema checks the types.
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  ajv.addSchema(schema, "client");
  const validate = ajv.getSchema(`client#/$defs/${definition}`);
  if (!validate) throw new Error(`noli-client.schema.json has no definition ${definition}.`);
  return validate;
}
