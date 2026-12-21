// Ported from the desktop's `apps/web/src/references/prepareThreadReferences.ts`; it depends only
// on the contracts, so the phone issues the same grants in the same order.
import { threadContextsOutsideEnvironment } from "@noli/shared/composerContextReferences";
import type {
  ComposerContextRecord,
  EnvironmentId,
  OrchestrationMessageContext,
  ResponseContextRecord,
  ThreadContextRecord,
  ThreadId,
  ThreadReferenceActivateInput,
  ThreadReferenceDelegateInput,
  ThreadReferenceEndpoint,
  ThreadReferenceError,
  ThreadReferenceGrant,
  ThreadReferencePrepareInput,
  ThreadReferenceTarget,
} from "@noli/contracts";

const MAX_IN_FLIGHT = 4;

export type ThreadReferenceFailure = ThreadReferenceError["reason"];

/** A thread on another machine that a message about to be sent refers to. */
export interface ThreadReferenceSource {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
}

/** Each call rejects with a `ThreadReferenceError`, or anything else for a transport failure. */
export interface ThreadReferenceCalls {
  readonly prepare: (
    environmentId: EnvironmentId,
    input: ThreadReferencePrepareInput,
  ) => Promise<ThreadReferenceEndpoint>;
  readonly delegate: (
    environmentId: EnvironmentId,
    input: ThreadReferenceDelegateInput,
  ) => Promise<ThreadReferenceGrant>;
  readonly activate: (
    environmentId: EnvironmentId,
    input: ThreadReferenceActivateInput,
  ) => Promise<ThreadReferenceGrant>;
  readonly revoke: (environmentId: EnvironmentId, input: ThreadReferenceTarget) => Promise<void>;
}

export type ThreadReferenceOutcome =
  | { readonly ok: true; readonly grants: ReadonlyMap<string, ThreadReferenceGrant> }
  | {
      readonly ok: false;
      readonly source: ThreadReferenceSource;
      readonly reason: ThreadReferenceFailure;
    };

export const threadReferenceSourceKey = (source: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) => `${source.environmentId}\u0000${source.threadId}`;

class Refusal {
  readonly reason: ThreadReferenceFailure;
  constructor(reason: ThreadReferenceFailure) {
    this.reason = reason;
  }
}

const failureOf = (error: unknown): ThreadReferenceFailure => {
  if (error instanceof Refusal) return error.reason;
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "ThreadReferenceError" &&
    "reason" in error
  ) {
    return error.reason as ThreadReferenceFailure;
  }
  return "unavailable";
};

const sameEndpoint = (left: ThreadReferenceEndpoint, right: ThreadReferenceEndpoint) =>
  left.environmentId === right.environmentId &&
  left.machineId === right.machineId &&
  left.threadId === right.threadId;

/**
 * Issues one live grant per source thread before a message is sent: the destination names
 * itself, each source issues a grant to it, and the destination imports that grant. Every
 * answer must name the machines and threads asked for, and `isCurrent` is checked after each
 * step. On any failure the grants already issued are revoked, best effort, and nothing is sent.
 */
export async function prepareThreadReferences(input: {
  readonly destination: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly sources: ReadonlyArray<ThreadReferenceSource>;
  readonly calls: ThreadReferenceCalls;
  readonly isCurrent: () => boolean;
}): Promise<ThreadReferenceOutcome> {
  const { destination, calls, isCurrent } = input;
  const sources = [
    ...new Map(input.sources.map((source) => [threadReferenceSourceKey(source), source])).values(),
  ];
  const grants = new Map<string, ThreadReferenceGrant>();
  if (sources.length === 0) return { ok: true, grants };

  const issued: Array<{ grant: ThreadReferenceGrant; activated: boolean }> = [];
  const outcome: {
    failure: { source: ThreadReferenceSource; reason: ThreadReferenceFailure } | null;
  } = { failure: null };
  const check = () => {
    if (outcome.failure !== null || !isCurrent()) throw new Refusal("cancelled");
  };

  let endpoint: ThreadReferenceEndpoint;
  try {
    endpoint = await calls.prepare(destination.environmentId, { threadId: destination.threadId });
    if (
      endpoint.environmentId !== destination.environmentId ||
      endpoint.threadId !== destination.threadId
    ) {
      throw new Refusal("denied");
    }
    check();
  } catch (error) {
    return { ok: false, source: sources[0]!, reason: failureOf(error) };
  }

  const grantOne = async (source: ThreadReferenceSource) => {
    const grant = await calls.delegate(source.environmentId, {
      threadId: source.threadId,
      destination: endpoint,
    });
    const entry = { grant, activated: false };
    issued.push(entry);
    if (
      grant.source.environmentId !== source.environmentId ||
      grant.source.threadId !== source.threadId ||
      !sameEndpoint(grant.destination, endpoint)
    ) {
      throw new Refusal("denied");
    }
    check();
    const imported = await calls.activate(destination.environmentId, {
      threadId: destination.threadId,
      sourceMachineId: grant.source.machineId,
      referenceId: grant.referenceId,
    });
    entry.activated = true;
    if (
      imported.referenceId !== grant.referenceId ||
      !sameEndpoint(imported.source, grant.source) ||
      !sameEndpoint(imported.destination, grant.destination)
    ) {
      throw new Refusal("denied");
    }
    check();
    grants.set(threadReferenceSourceKey(source), grant);
  };

  const queue = [...sources];
  const worker = async () => {
    for (let source = queue.shift(); source !== undefined; source = queue.shift()) {
      if (outcome.failure !== null) return;
      try {
        await grantOne(source);
      } catch (error) {
        outcome.failure ??= { source, reason: failureOf(error) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, sources.length) }, worker));

  const settled = outcome.failure;
  if (settled === null) return { ok: true, grants };
  for (const { grant, activated } of issued) {
    const target = { referenceId: grant.referenceId };
    void calls
      .revoke(grant.source.environmentId, { ...target, threadId: grant.source.threadId })
      .catch(() => undefined);
    if (activated) {
      void calls
        .revoke(destination.environmentId, { ...target, threadId: destination.threadId })
        .catch(() => undefined);
    }
  }
  return { ok: false, ...settled };
}

/** Threads and quoted responses in a message that live on a machine this one cannot read. */
export function threadReferenceSources(input: {
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
  readonly referencedContextIds: ReadonlySet<string>;
  readonly replyTo: ResponseContextRecord | null;
}): { threads: ThreadReferenceSource[]; responses: ThreadReferenceSource[] } {
  const elsewhere = (environmentId: EnvironmentId) =>
    environmentId !== input.environmentId && !input.linkedEnvironments.has(environmentId);
  return {
    threads: input.threadContexts
      .filter(
        (record) =>
          input.referencedContextIds.has(record.contextId) && elsewhere(record.environmentId),
      )
      .map(({ environmentId, threadId, title }) => ({ environmentId, threadId, title })),
    responses:
      input.replyTo !== null && elsewhere(input.replyTo.citation.environmentId)
        ? [
            {
              environmentId: input.replyTo.citation.environmentId,
              threadId: input.replyTo.citation.threadId,
              title: input.replyTo.label,
            },
          ]
        : [],
  };
}

/**
 * Writes each granted reference into its records. A reference copied from an earlier message
 * belongs to that message's thread, so records without a fresh grant lose it.
 */
export function withThreadReferences(
  input: {
    readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
    readonly replyTo: ResponseContextRecord | null;
  },
  grants: ReadonlyMap<string, ThreadReferenceGrant>,
): { threadContexts: ThreadContextRecord[]; replyTo: ResponseContextRecord | null } {
  const rewrite = <R extends { readonly referenceId?: ThreadReferenceGrant["referenceId"] }>(
    record: R,
    grant: ThreadReferenceGrant | undefined,
  ): R => {
    if (grant !== undefined) return { ...record, referenceId: grant.referenceId };
    if (record.referenceId === undefined) return record;
    const { referenceId: _stale, ...rest } = record;
    return rest as R;
  };
  return {
    threadContexts: input.threadContexts.map((record) =>
      rewrite(record, grants.get(threadReferenceSourceKey(record))),
    ),
    replyTo:
      input.replyTo === null
        ? null
        : rewrite(input.replyTo, grants.get(threadReferenceSourceKey(input.replyTo.citation))),
  };
}

/**
 * The threads a message refers to on machines its destination can't read (neither its own nor
 * linked), which each need a live grant, and the first that can't have one because a machine
 * doesn't serve references.
 */
export function messageThreadReferences(input: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly records: ReadonlyArray<ComposerContextRecord>;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly serves: (environmentId: EnvironmentId) => boolean;
}): { readonly sources: ThreadReferenceSource[]; readonly blocked: ThreadContextRecord | null } {
  const outside = threadContextsOutsideEnvironment(input);
  const blocked =
    outside.find(
      (record) => !input.serves(input.environmentId) || !input.serves(record.environmentId),
    ) ?? null;
  const sources = [
    ...new Map(
      outside.map(({ environmentId, threadId, title }) => [
        threadReferenceSourceKey({ environmentId, threadId }),
        { environmentId, threadId, title },
      ]),
    ).values(),
  ];
  return { sources, blocked };
}

/** A message's context with each thread record carrying its fresh grant, or none. */
export function contextWithThreadReferences(
  context: OrchestrationMessageContext | undefined,
  grants: ReadonlyMap<string, ThreadReferenceGrant>,
): OrchestrationMessageContext | undefined {
  if (context === undefined) return undefined;
  return {
    ...context,
    records: context.records.map((record) =>
      record.kind === "thread" && "threadId" in record
        ? (withThreadReferences({ threadContexts: [record], replyTo: null }, grants)
            .threadContexts[0] ?? record)
        : record,
    ),
  };
}

/**
 * Before an edit of a message the server has queued is saved: the live grants its thread
 * references need, as the desktop prepares them, so a thread chip added in the edit has access.
 * The context comes back carrying them; or the machine that can't serve references (`blocked`), or
 * why the grant failed.
 */
export async function grantEditedMessageReferences(input: {
  readonly destination: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly serves: (environmentId: EnvironmentId) => boolean;
  readonly isCurrent: () => boolean;
  readonly grant: (input: {
    readonly destination: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
    readonly sources: ReadonlyArray<ThreadReferenceSource>;
    readonly context: OrchestrationMessageContext | undefined;
    readonly isCurrent: () => boolean;
  }) => Promise<
    | { readonly ok: true; readonly context: OrchestrationMessageContext | undefined }
    | { readonly ok: false; readonly reason: ThreadReferenceFailure; readonly message: string }
  >;
}): Promise<
  | { readonly ok: true; readonly context: OrchestrationMessageContext | undefined }
  | { readonly ok: false; readonly blocked: EnvironmentId }
  | { readonly ok: false; readonly reason: ThreadReferenceFailure; readonly message: string }
> {
  const references = messageThreadReferences({
    environmentId: input.destination.environmentId,
    text: input.text,
    records: input.context?.records ?? [],
    linkedEnvironments: input.linkedEnvironments,
    serves: input.serves,
  });
  if (references.blocked !== null) {
    return {
      ok: false,
      blocked: input.serves(input.destination.environmentId)
        ? references.blocked.environmentId
        : input.destination.environmentId,
    };
  }
  // Nothing to grant: a reference id copied from another message is dropped, as a send drops it.
  if (references.sources.length === 0) {
    return { ok: true, context: contextWithThreadReferences(input.context, new Map()) };
  }
  return input.grant({
    destination: input.destination,
    sources: references.sources,
    context: input.context,
    isCurrent: input.isCurrent,
  });
}
