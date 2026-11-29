import type {
  ForgeApprovalSubject,
  ForgeCiJob,
  ForgeCiRun,
  ForgeResourceHandle,
} from "@melonsmasher/noli-contracts";

/**
 * Tasks routes (navigation/index.tsx). Path params are short and readable;
 * a forge handle the screen needs travels as a JSON param from the screen
 * that read it (a query parameter in a link). A link without it shows how to
 * get there instead of guessing the handle.
 */
export interface ProjectParams extends Record<string, unknown> {
  readonly machine: string;
  readonly project: string;
}

export interface IssueParams extends ProjectParams {
  /** The issue's number, for the title and the link. */
  readonly number: string;
  /** `JSON.stringify(ForgeResourceHandle)` of the issue. */
  readonly handle?: string;
}

export interface AttemptParams extends ProjectParams {
  readonly attempt: string;
}

export interface ReviewParams extends ProjectParams {
  readonly number: string;
  readonly handle?: string;
}

export interface CiParams extends ProjectParams {
  /** Exact commit (40 or 64 hex). */
  readonly sha: string;
  /** The ref CI was triggered for, when known (needed to start a pipeline). */
  readonly ref?: string;
  /** `JSON.stringify` of the review whose CI this is. */
  readonly review?: string;
}

export interface CiLogParams extends ProjectParams {
  readonly sha: string;
  /** `JSON.stringify(ForgeCiRun)` and `JSON.stringify(ForgeCiJob)`. */
  readonly run?: string;
  readonly job?: string;
}

export interface ApprovalParams extends Record<string, unknown> {
  readonly machine: string;
  readonly operation: string;
  /** `JSON.stringify(ForgeApprovalSubject)`; looked up in the machine's queue when absent. */
  readonly subject?: string;
}

function parse(text: string | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A forge handle from a route param, or null when absent or malformed. */
export function handleParam(text: string | undefined): ForgeResourceHandle | null {
  const value = parse(text);
  if (
    isObject(value) &&
    typeof value.origin === "string" &&
    typeof value.account === "string" &&
    typeof value.kind === "string" &&
    typeof value.web_url === "string" &&
    isObject(value.repository) &&
    isObject(value.resource)
  ) {
    return value as unknown as ForgeResourceHandle;
  }
  return null;
}

export function subjectParam(text: string | undefined): ForgeApprovalSubject | null {
  const value = parse(text);
  if (!isObject(value)) return null;
  if (value.kind === "thread" && typeof value.thread_id === "string") {
    return { kind: "thread", thread_id: value.thread_id };
  }
  if (value.kind === "repository_human" && isObject(value.repository)) {
    return value as unknown as ForgeApprovalSubject;
  }
  return null;
}

export function runParam(text: string | undefined): ForgeCiRun | null {
  const value = parse(text);
  return isObject(value) &&
    typeof value.sha === "string" &&
    handleParam(JSON.stringify(value.handle))
    ? (value as unknown as ForgeCiRun)
    : null;
}

export function jobParam(text: string | undefined): ForgeCiJob | null {
  const value = parse(text);
  return isObject(value) &&
    typeof value.name === "string" &&
    handleParam(JSON.stringify(value.handle))
    ? (value as unknown as ForgeCiJob)
    : null;
}

/** The number in a handle, for titles and links ("12" for issue #12). */
export function handleNumber(handle: ForgeResourceHandle): string {
  return "number" in handle.resource ? (handle.resource.number ?? "") : "";
}
