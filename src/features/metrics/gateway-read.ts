import type {
  GatewayRequest,
  GatewayResponse,
  UiCommand,
  UiCommandResult,
} from "@melonsmasher/noli-contracts";

import { ClientError } from "../../../modules/noli-runtime";

/**
 * The Gateway reads Metrics may send (Read scope, noli `gateway/mod.rs:314+`).
 * Pricing, account, policy, login, key, compatible, fleet and sync edits and
 * every `diagnostics.*` command are Admin: the phone shows results
 * and never offers them.
 */
export const METRICS_GATEWAY_READS = [
  "usage.overview",
  "usage.breakdown",
  "usage.projects",
  "usage.series",
  "usage.requests",
  "usage.messages",
  "pricing.list",
  "accounts.list",
  "policy.get",
  "policy.preview",
  "policy.conflicts",
  "catalog.list",
  "models.comparison",
] as const satisfies readonly GatewayRequest["op"][];

export type GatewayReadOp = (typeof METRICS_GATEWAY_READS)[number];
export type GatewayRead = Extract<GatewayRequest, { op: GatewayReadOp }>;
export type GatewayReadResult<O extends GatewayReadOp> =
  Extract<GatewayResponse, { op: O }> extends { result: infer R } ? R : never;

/** `data.call` from the data layer (contract §8), narrowed to what Metrics needs. */
export type CommandCaller = (
  machineId: string,
  call: { command: UiCommand; expected?: number | null },
) => Promise<UiCommandResult>;

/**
 * Sends one Gateway read and returns its typed result. An op outside the
 * allowlist throws before anything is sent, so no Admin command is reachable
 * through Metrics even by a mistyped cast.
 */
export async function gatewayRead<R extends GatewayRead>(
  call: CommandCaller,
  machineId: string,
  request: R,
): Promise<GatewayReadResult<R["op"]>> {
  const allowed: readonly string[] = METRICS_GATEWAY_READS;
  if (!allowed.includes(request.op)) throw new Error(`Metrics may not send gateway ${request.op}`);
  const answer = await call(machineId, { command: { command: "gateway", request } });
  if (
    answer.command !== "gateway" ||
    answer.result.op !== request.op ||
    !("result" in answer.result)
  ) {
    throw new Error("The machine returned an unexpected Gateway result.");
  }
  // The op check above pairs the response with this request's result type.
  const result = answer.result.result as GatewayReadResult<R["op"]>;
  return result;
}

/** The server's verbatim UI error code, if the failure carries one. */
export function uiErrorCode(error: unknown): string | null {
  return error instanceof ClientError ? error.error.code : null;
}
