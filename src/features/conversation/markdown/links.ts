import type { ForgeResourceHandle } from "@melonsmasher/noli-contracts";
import {
  decodeContextReference,
  validWorkspacePath,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";
import {
  FORGE_RESOURCE_KINDS,
  resourceIdentifier,
  resourceLabel,
} from "@melonsmasher/noli-presentation/forge";

/**
 * Which links agent output may carry (desktop `markdown.ts` `MarkdownPolicy`).
 * `conversation` is the thread's own prose; `provider` is forge text (issue
 * and review bodies), which must never gain local file, context or thread
 * authority.
 */
export type MarkdownPolicy = "conversation" | "provider";

/** A link a reader may open by tapping it; nothing opens on its own. */
export type LinkTarget =
  | { readonly kind: "web"; readonly href: string }
  | { readonly kind: "mail"; readonly href: string }
  | { readonly kind: "context"; readonly href: string; readonly reference: ContextReference }
  | { readonly kind: "file"; readonly href: string; readonly path: string }
  | {
      readonly kind: "forge";
      readonly href: string;
      readonly handle: ForgeResourceHandle;
      /** "Issue", "Merge request", … */
      readonly label: string;
      /** "#12", "!7", … */
      readonly identifier: string;
    };

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const keys = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));
const decimal = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9][0-9]{0,39}$/.test(value);
const opaque = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 2048 &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(value);

/** Desktop `forge-resources.ts` `isHandle`: the exact handle shape, nothing more. */
function isHandle(value: unknown): value is ForgeResourceHandle {
  if (
    !object(value) ||
    !keys(value, ["origin", "account", "repository", "kind", "resource", "web_url"])
  )
    return false;
  if (
    typeof value.kind !== "string" ||
    !Object.hasOwn(FORGE_RESOURCE_KINDS, value.kind) ||
    typeof value.account !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value.account) ||
    typeof value.origin !== "string" ||
    typeof value.web_url !== "string" ||
    !object(value.repository) ||
    !object(value.resource)
  )
    return false;
  const repository = value.repository;
  const resource = value.resource;
  const github = repository.provider === "github";
  if (github) {
    if (
      !keys(repository, ["provider", "repository_id", "node_id"]) ||
      !decimal(repository.repository_id) ||
      !opaque(repository.node_id)
    )
      return false;
  } else if (
    repository.provider !== "gitlab" ||
    !keys(repository, ["provider", "project_id"]) ||
    !decimal(repository.project_id)
  )
    return false;
  const numbered = ["issue", "review", "milestone"].includes(value.kind);
  switch (resource.type) {
    case "github":
      if (
        !github ||
        !keys(resource, ["type", "id", "node_id", "number"]) ||
        !decimal(resource.id) ||
        (resource.number != null && !decimal(resource.number)) ||
        (resource.node_id != null && !opaque(resource.node_id)) ||
        ["tag", "review_thread", "project_item"].includes(value.kind)
      )
        return false;
      break;
    case "gitlab":
      if (
        github ||
        !keys(resource, ["type", "id", "number"]) ||
        !decimal(resource.id) ||
        (resource.number != null && !decimal(resource.number)) ||
        ["tag", "review_thread", "release", "project_item"].includes(value.kind)
      )
        return false;
      break;
    case "github_node":
      if (
        !github ||
        !keys(resource, ["type", "node_id"]) ||
        !opaque(resource.node_id) ||
        !["review_thread", "project_item"].includes(value.kind)
      )
        return false;
      break;
    case "gitlab_discussion":
      if (
        github ||
        value.kind !== "review_thread" ||
        !keys(resource, ["type", "discussion_id"]) ||
        !opaque(resource.discussion_id)
      )
        return false;
      break;
    case "gitlab_release":
      if (
        github ||
        value.kind !== "release" ||
        !keys(resource, ["type", "tag_name"]) ||
        !opaque(resource.tag_name)
      )
        return false;
      break;
    case "gitlab_board_item":
      if (
        github ||
        value.kind !== "project_item" ||
        !keys(resource, ["type", "board_id", "issue_id"]) ||
        !decimal(resource.board_id) ||
        !decimal(resource.issue_id)
      )
        return false;
      break;
    case "github_tag":
    case "gitlab_tag":
      if (
        (resource.type === "github_tag") !== github ||
        value.kind !== "tag" ||
        !keys(resource, ["type", "name"]) ||
        !opaque(resource.name)
      )
        return false;
      break;
    default:
      return false;
  }
  if (numbered && !decimal(resource.number)) return false;
  if (
    value.kind === "repository" &&
    resource.id !== (github ? repository.repository_id : repository.project_id)
  )
    return false;
  if (
    value.kind === "repository" &&
    github &&
    resource.node_id != null &&
    resource.node_id !== repository.node_id
  )
    return false;
  // The origin has no fragment; the destination may (a comment's `#note_…`), as on desktop.
  const origin = canonicalUrl(value.origin, false);
  const destination = canonicalUrl(value.web_url, true);
  if (!origin || !destination || !localOrHttps(origin) || !localOrHttps(destination)) return false;
  // Stored without a trailing slash; the destination is a full URL under the origin's path.
  if (value.origin.endsWith("/") || origin.origin !== destination.origin) return false;
  if (!destination.path.startsWith("/")) return false;
  return destination.path === origin.path || destination.path.startsWith(`${origin.path}/`);
}

interface CanonicalUrl {
  /** `scheme://host[:port]` */
  readonly origin: string;
  readonly https: boolean;
  readonly host: string;
  /** Empty or starting with `/`. */
  readonly path: string;
}

/** Path characters WHATWG keeps as they are (RFC 3986 unreserved, sub-delims, `:@/%`). */
const PATH = "[A-Za-z0-9\\-._~!$&'()*+,;=:@/%]";
const CANONICAL = new RegExp(
  `^(https?)://([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\\[::1\\])(?::([1-9][0-9]{0,4}))?(/${PATH}*)?(#(?:${PATH}|\\?)*)?$`,
);

/**
 * A canonical http(s) URL, or null. React Native's `URL` is a regex shim
 * that neither normalizes nor rejects, so the handle is checked strictly
 * here: lowercase host, optional port, a path of characters URL parsing
 * keeps as they are and without dot segments (also percent-encoded ones,
 * `%2e`, which parsing resolves), no credentials or query, and a fragment
 * only where `fragment` allows one. Anything WHATWG would rewrite is
 * refused, which keeps desktop's rule that the URL equals its canonical form.
 */
function canonicalUrl(value: string, fragment: boolean): CanonicalUrl | null {
  const match = CANONICAL.exec(value);
  if (!match || (match[5] && !fragment)) return null;
  const path = match[4] ?? "";
  const port = match[3];
  if (
    (port && Number(port) > 65535) ||
    path
      .split("/")
      .map((part) => part.replace(/%2e/gi, "."))
      .some((part) => part === "." || part === "..")
  )
    return null;
  return {
    origin: `${match[1]}://${match[2]}${port ? `:${port}` : ""}`,
    https: match[1] === "https",
    host: match[2]!,
    path,
  };
}

/** https anywhere; plain http only to the loopback host (a local forge proxy). */
function localOrHttps(url: CanonicalUrl): boolean {
  return url.https || /^127(?:\.[0-9]+){3}$/.test(url.host) || url.host === "[::1]";
}

/**
 * Decodes a `noli-forge:resource?handle=…` link (desktop `decodeForgeResource`).
 * Decoding is not authorization: every action revalidates server-side.
 */
export function decodeForgeResource(href: string): ForgeResourceHandle | null {
  if (href.length > 64 * 1024) return null;
  const match = /^noli-forge:resource\?handle=([^&#]*)$/i.exec(href);
  if (!match) return null;
  try {
    const payload = decodeURIComponent(match[1]!.replace(/\+/g, " "));
    if (!payload || payload.length > 16 * 1024) return null;
    const value: unknown = JSON.parse(payload);
    return isHandle(value) ? value : null;
  } catch {
    return null;
  }
}

const WEB = /^https?:\/\//i;
const MAIL = /^mailto:/i;

/**
 * The tap target of a Markdown link under `policy`, or null when the link is
 * inert (shown as text). Conversation prose allows https/http, mailto,
 * `noli-context:`, `noli-file:` (a workspace path whose text is its basename,
 * as desktop renders it) and decodable `noli-forge:` handles; provider text
 * allows only http(s) and mailto. `javascript:`, `data:`, relative links and
 * every other scheme are inert.
 */
export function linkTarget(
  href: string,
  policy: MarkdownPolicy,
  text: string | null = null,
): LinkTarget | null {
  const trimmed = href.trim();
  if (WEB.test(trimmed)) {
    // Credentials are never handed to a host from a tap, and nothing a URL
    // parser could read two ways (backslashes, whitespace, controls) opens.
    const authority = /^https?:\/\/([^/?#]*)/i.exec(trimmed)?.[1] ?? "";
    if (!authority || authority.includes("@") || /[\s\\\u0000-\u001f\u007f]/.test(trimmed))
      return null;
    return { kind: "web", href: trimmed };
  }
  if (MAIL.test(trimmed)) return { kind: "mail", href: trimmed };
  if (policy === "provider") return null;
  if (/^noli-context:/i.test(trimmed)) {
    const reference = decodeContextReference(trimmed);
    return reference ? { kind: "context", href: trimmed, reference } : null;
  }
  if (/^noli-forge:/i.test(trimmed)) {
    const handle = decodeForgeResource(trimmed);
    return handle
      ? {
          kind: "forge",
          href: trimmed,
          handle,
          label: resourceLabel(handle),
          identifier: resourceIdentifier(handle),
        }
      : null;
  }
  // Desktop turns a relative link whose text is its file name into `noli-file:`.
  const raw = /^noli-file:/i.test(trimmed) ? trimmed.slice("noli-file:".length) : trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!validWorkspacePath(path)) return null;
  if (raw === trimmed && text !== path.split("/").at(-1)) return null;
  return { kind: "file", href: `noli-file:${raw}`, path };
}
