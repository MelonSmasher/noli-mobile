/**
 * Remote paths for the new-thread flow. Every path here names a folder on the
 * selected machine, never on the phone.
 */

/** A repository's folder name from a clone URL or `owner/name` (desktop `repoNameFrom`). */
export function repoNameFrom(source: string): string {
  const trimmed = source
    .trim()
    .replace(/[\\/]+$/, "")
    .replace(/\.git$/i, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf(":"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

/** `parent/child` without doubling the separator (desktop `joinPath`). */
export function joinPath(parent: string, child: string): string {
  if (!parent) return child;
  return parent.endsWith("/") ? `${parent}${child}` : `${parent}/${child}`;
}

/** `~/x` for paths under the machine's home, for display. */
export function tildePath(path: string, home: string | null | undefined): string {
  if (!home || home === "/") return path;
  const root = home.replace(/\/+$/, "");
  if (path === root) return "~";
  return path.startsWith(`${root}/`) ? `~${path.slice(root.length)}` : path;
}

/**
 * Where a clone lands unless the user edits it: the machine's project folder
 * (`project_base_dir`, else home) plus the repository's name. Empty until the
 * source names a repository.
 */
export function cloneDestination(source: string, baseDir: string | null | undefined): string {
  const name = repoNameFrom(source);
  return name ? joinPath(baseDir || "~", name) : "";
}

/** Why a new folder name can't be used, or null when it can. */
export function folderNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a folder name.";
  if (trimmed === "." || trimmed === "..") return "Choose a folder name other than . or ..";
  if (/[\\/]/.test(trimmed)) return "A folder name can't contain / or \\.";
  return null;
}

/**
 * The folder `projects.add` receives: the listed folder itself, or a new
 * child of it when creating one. Null while the new name is unusable.
 */
export function folderTarget(listedPath: string, create: boolean, name: string): string | null {
  if (!create) return listedPath;
  return folderNameProblem(name) === null ? joinPath(listedPath, name.trim()) : null;
}
