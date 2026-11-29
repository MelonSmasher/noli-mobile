import { readFileSync } from "node:fs";

import type { UiCommand, UiCommandResult } from "@melonsmasher/noli-contracts";

import {
  gatewayRead,
  METRICS_GATEWAY_READS,
  type CommandCaller,
  type GatewayRead,
} from "./gateway-read";

const schema: { $defs: Record<string, { oneOf: { properties: { op?: { const: string } } }[] }> } =
  JSON.parse(
    readFileSync(
      require.resolve("@melonsmasher/noli-contracts/schemas/noli-client.schema.json"),
      "utf8",
    ),
  );
const GATEWAY_OPS = schema.$defs.GatewayRequest!.oneOf.map(
  (variant) => variant.properties.op!.const,
);
const ADMIN_OPS = GATEWAY_OPS.filter(
  (op) => !(METRICS_GATEWAY_READS as readonly string[]).includes(op),
);

describe("gateway read allowlist", () => {
  it("is a subset of the contract's Gateway ops and excludes every Admin op the issue names", () => {
    expect(GATEWAY_OPS).toEqual(expect.arrayContaining([...METRICS_GATEWAY_READS]));
    for (const admin of [
      "pricing.set",
      "pricing.refresh",
      "accounts.update",
      "accounts.remove",
      "login.start",
      "login.cancel",
      "login.input",
      "keys.add",
      "keys.check",
      "compatible.get",
      "compatible.set",
      "policy.set",
      "policy.resolve",
      "gateway.sync",
    ].filter((op) => GATEWAY_OPS.includes(op))) {
      expect(ADMIN_OPS).toContain(admin);
    }
    expect(ADMIN_OPS.some((op) => op.startsWith("fleet."))).toBe(
      GATEWAY_OPS.some((op) => op.startsWith("fleet.")),
    );
  });

  it.each(ADMIN_OPS)("refuses %s before sending anything", async (op) => {
    const sent: UiCommand[] = [];
    const call: CommandCaller = async (_machine, { command }) => {
      sent.push(command);
      throw new Error("must not be sent");
    };
    // A cast is the only way to reach gatewayRead with an Admin op; the runtime guard still refuses it.
    const request = { op } as unknown as GatewayRead;
    await expect(gatewayRead(call, "m1", request)).rejects.toThrow(
      `Metrics may not send gateway ${op}`,
    );
    expect(sent).toEqual([]);
  });

  it("returns the typed result and rejects a mismatched answer", async () => {
    const answer =
      (result: UiCommandResult): CommandCaller =>
      async () =>
        result;
    await expect(
      gatewayRead(
        answer({
          command: "gateway",
          result: { op: "models.comparison", result: { pairs: [] } as never },
        }),
        "m1",
        {
          op: "models.comparison",
        },
      ),
    ).resolves.toEqual({ pairs: [] });
    await expect(
      gatewayRead(
        answer({ command: "gateway", result: { op: "accounts.list", result: [] } }),
        "m1",
        {
          op: "models.comparison",
        },
      ),
    ).rejects.toThrow("unexpected Gateway result");
  });
});
