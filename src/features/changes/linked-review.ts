import type {
  ChangeRequest,
  ForgeRepositoryRef,
  ForgeResourceHandle,
  ForgeResourcesResponse,
  Project,
} from "@melonsmasher/noli-contracts";

import { isExactSha } from "../tasks/model/ci";
import { sameValue } from "../tasks/model/equal";
import { projectRepository, tasksAvailable } from "../tasks/model/project";

/*
 * A thread's linked review opens in Tasks (the in-app review): the
 * Review screen for the review, the CI
 * screen for its checks. That needs a Tasks project that reads the review's
 * repository; any other review opens its web page, as before.
 */

/** The Tasks project a linked review opens in, and the repository Tasks reads it through. */
export interface ReviewProject {
  readonly project: Project;
  readonly repository: ForgeRepositoryRef;
}

/**
 * The thread's project, when the machine offers Tasks, Tasks can read the
 * project's forge repository, and that repository is the one the review
 * targets (a fork's upstream review is not). `null`: open the web page.
 */
export function reviewProject(
  change: ChangeRequest,
  project: Project | null,
  features: readonly string[],
): ReviewProject | null {
  if (!project || !tasksAvailable(features)) return null;
  const repository = projectRepository(project);
  if (repository.state !== "ready") return null;
  const { identity } = repository;
  const same =
    identity.forge === change.forge &&
    identity.host.toLowerCase() === change.host.toLowerCase() &&
    identity.path.toLowerCase() === change.repository.toLowerCase();
  return same ? { project, repository: repository.repository } : null;
}

/** The review the machine resolved, as the Tasks routes take it. */
export interface ResolvedReview {
  readonly handle: ForgeResourceHandle;
  /** The head commit, when the forge reported a full one. */
  readonly headSha: string | null;
  readonly headRef: string;
}

/** Desktop's wording (`SessionStatistics.svelte` `openReview`). */
export const NOT_THIS_REVIEW =
  "This linked review is not in the selected native target. Refresh the thread's review link.";
export const NO_HEAD =
  "The forge hasn't reported this review's head commit, so its CI can't be shown yet.";

/** A web address without its query, fragment or trailing slash; `null` when it isn't one. */
function webPath(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * Checks a `forge.resources resolve_review` answer before anything is opened
 * from it: it must be a review in the project's repository (stable ids, not
 * names) at the linked review's web address. Throws `NOT_THIS_REVIEW`
 * otherwise, so a stale link never opens another review.
 */
export function resolvedReview(
  change: ChangeRequest,
  repository: ForgeRepositoryRef,
  response: ForgeResourcesResponse,
): ResolvedReview {
  const { handle, data } = response.snapshot.resource;
  const address = webPath(handle.web_url);
  if (
    data.kind !== "review" ||
    handle.kind !== "review" ||
    handle.origin !== repository.origin ||
    !sameValue(handle.repository, repository.id) ||
    address === null ||
    address !== webPath(change.url)
  ) {
    throw new Error(NOT_THIS_REVIEW);
  }
  const sha = data.data.head_sha ?? null;
  return {
    handle,
    headSha: sha !== null && isExactSha(sha) ? sha : null,
    headRef: data.data.head_ref,
  };
}
