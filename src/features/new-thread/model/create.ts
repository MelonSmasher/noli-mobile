import type {
  CloneProtocol,
  ForgeKind,
  Project,
  ProjectSource,
  RepositoryInfo,
  Settings,
  ThreadSettings,
  UiCommand,
} from "@melonsmasher/noli-contracts";

export const FORGE_LABEL: Readonly<Record<ForgeKind, string>> = {
  github: "GitHub",
  gitlab: "GitLab",
};

export const FORGE_PLACEHOLDER: Readonly<Record<ForgeKind, string>> = {
  github: "owner/repo",
  gitlab: "group/project",
};

/** The OMP profile new threads use (desktop `beginChat`); null leaves it to the server. */
export function newThreadProfile(settings: Settings | null): string | null {
  return settings?.omp?.default_profile ?? null;
}

/**
 * Settings for a new thread before any picker is touched: the machine's
 * profile, inherited approval, and the Gateway's model and thinking.
 */
export function defaultThreadSettings(settings: Settings | null): ThreadSettings {
  return {
    approval: "agent_default",
    model: null,
    thinking: null,
    profile: newThreadProfile(settings),
  };
}

/**
 * Desktop `beginChat`: a Git project works in a new worktree unless the
 * machine's default workspace is the checkout. Unread settings default on.
 */
export function defaultWorktree(
  project: Pick<Project, "is_git"> | null,
  settings: Pick<Settings, "default_workspace"> | null,
): boolean {
  return project !== null && project.is_git && settings?.default_workspace !== "checkout";
}

export interface ThreadChoices {
  /** Null for a projectless chat. */
  readonly project: Pick<Project, "id" | "is_git"> | null;
  readonly worktree: boolean;
  /** Full ref from `projects.branches`; null starts from the checkout's HEAD. */
  readonly base: string | null;
  readonly settings: ThreadSettings;
  readonly title: string;
}

/**
 * `threads.create` for the draft's choices. A projectless chat and a
 * non-Git project never send a worktree or base (`lib.rs:3056-3059`); a base
 * only travels with a worktree.
 */
export function threadsCreateCommand(choices: ThreadChoices): UiCommand {
  const worktree = choices.project !== null && choices.project.is_git && choices.worktree;
  const title = choices.title.trim();
  return {
    command: "threads.create",
    project_id: choices.project?.id ?? null,
    settings: choices.settings,
    worktree,
    base: worktree ? choices.base : null,
    title: title || null,
  };
}

/** `projects.add`; the server opens the project's first thread with these settings. */
export function projectsAddCommand(source: ProjectSource, settings: ThreadSettings): UiCommand {
  return { command: "projects.add", source, settings };
}

/** Desktop `lookup`: GitHub clones over HTTPS, GitLab over SSH, else whichever URL exists. */
export function defaultProtocol(
  info: Pick<RepositoryInfo, "forge" | "ssh_url" | "https_url">,
): CloneProtocol {
  const preferred: CloneProtocol = info.forge === "github" ? "https" : "ssh";
  if (preferred === "ssh" && !info.ssh_url && info.https_url) return "https";
  if (preferred === "https" && !info.https_url && info.ssh_url) return "ssh";
  return preferred;
}

/** Protocols the repository offers a URL for. */
export function availableProtocols(
  info: Pick<RepositoryInfo, "ssh_url" | "https_url">,
): readonly CloneProtocol[] {
  const protocols: CloneProtocol[] = [];
  if (info.ssh_url) protocols.push("ssh");
  if (info.https_url) protocols.push("https");
  return protocols;
}

/** `owner/repo` as `sources.lookup` takes it, or why the input can't be looked up. */
export function forgeRepository(
  input: string,
  forge: ForgeKind,
): { readonly repository: string } | { readonly problem: string } {
  const repository = input.trim().replace(/^\/+|\/+$/g, "");
  return repository.includes("/")
    ? { repository }
    : { problem: `Enter the repository as ${FORGE_PLACEHOLDER[forge]}.` };
}
