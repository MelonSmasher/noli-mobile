import { classifyMarkdownImageSource } from "@noli/client-runtime/markdown-images";
import {
  resolveMediaSource,
  type ResolveMediaSourceInput,
} from "@noli/client-runtime/media-source";

import { isThirdPartyMediaUrl } from "./thirdPartyMedia";

export function resolveMobileMarkdownMediaSource(href: string, input: ResolveMediaSourceInput) {
  const media = resolveMediaSource(href, input);
  if (media?.access === "direct" && isThirdPartyMediaUrl(media.uri)) return null;
  if (media?.access !== "unavailable" || !input.workspaceRoot) return media;
  const source = classifyMarkdownImageSource(href, input.workspaceRoot);
  if (source._tag !== "WorkspaceFile") return media;
  return {
    ...media,
    access: "environment" as const,
    resource: {
      _tag: "draft-workspace-file" as const,
      cwd: input.workspaceRoot,
      path: source.path,
    },
  };
}
