# Mobile forked dependencies

Change a tarball in this directory through its fork, never with a pnpm patch: `.pnpmfile.cjs` fails the install when `patchedDependencies` names one, since the next tarball would drop the patch without a trace. Native clients need rebuilding whenever either dependency changes.

## `react-native-screens`

Built from the [T3 Screens fork](https://github.com/pingdotgg/react-native-screens) (`t3/main`, version `5.0.0-t3.N`). Each tarball includes compiled JS, declarations, native source, and `t3-fork.json` recording its version, source commit, and upstream base.

To update, sync `main` with upstream, merge it and required branches into `t3/main`, bump `5.0.0-t3.N`, pin `t3Fork.upstreamCommit`, commit, tag `t3-v<version>`, and pack from a clean checkout with Node 24 and the fork's pinned Yarn:

```sh
yarn --cwd /tmp/t3-screens-fork pack:t3 /absolute/path/to/t3code/apps/mobile/deps
```

Push the commit and tag before submitting the app change, replace the old archive, update `apps/mobile/package.json`, and run `vp i`. The same iOS binary supports iPhone, iPad, and Duo; Duo support requires a binary built with the iOS 27.1 SDK (an OTA cannot add native APIs).

## `react-native-enriched-markdown`

Built from the [`t3/mobile-tarball-compact` branch](https://github.com/pingdotgg/enriched-markdown/tree/t3/mobile-tarball-compact). It carries one commit per change on top of upstream, including [read-aloud text highlighting](https://github.com/software-mansion/enriched-markdown/pull/1218) and the fix for wrapping invalid inline math. Its `t3-fork.json` records the exact source commit and upstream base; in Noli's build that commit is the one its patches make, and the `noli` field names the fork commit it is based on. React block renderers, signed image sources, the `onLinksChange` link list (`renderers`, `resolveImageSource`, `onLinksChange`), the iOS streaming memory bounds, `onSelectionCopy`, `copyLinksAs` ([#962](https://github.com/software-mansion/enriched-markdown/pull/962)), iOS Copy as Markdown keeping bold spans whole, line breaks in copied table cells written as `<br>` ([#1144](https://github.com/software-mansion/enriched-markdown/pull/1144)), iOS tiled code blocks ([#1238](https://github.com/software-mansion/enriched-markdown/pull/1238)), opaque iOS long-pressed blockquote previews ([#1232](https://github.com/software-mansion/enriched-markdown/pull/1232)), inline link icons ([#1242](https://github.com/software-mansion/enriched-markdown/pull/1242)), and iOS `ui-monospace` resolution ([#1251](https://github.com/software-mansion/enriched-markdown/pull/1251)) are upstream. Other patches still carried by the fork are development-host autolinks ([#961](https://github.com/software-mansion/enriched-markdown/pull/961)) and hash-route link fragments ([mity/md4c#454](https://github.com/mity/md4c/pull/454), arriving through [md4c#7](https://github.com/software-mansion-labs/md4c/pull/7)), `md4cFlags.preserveWindowsPaths`, which keeps backslashes in Windows drive paths in prose ([#1105](https://github.com/software-mansion/enriched-markdown/pull/1105), after [mity/md4c#477](https://github.com/mity/md4c/pull/477)), GitHub's strikethrough rules for `~` ([md4c#6](https://github.com/software-mansion-labs/md4c/pull/6)), `\(…\)` and `\[…\]` math delimiters ([#1043](https://github.com/software-mansion/enriched-markdown/pull/1043), [md4c#4](https://github.com/software-mansion-labs/md4c/pull/4)), and Android measuring text in the span order its view draws it, so code blocks nested in list items no longer make a reply overlap the next message ([#1145](https://github.com/software-mansion/enriched-markdown/pull/1145)).

Noli's tarball is that fork's commit `cc403e25` plus Noli's patches in [`enriched-markdown/`](enriched-markdown/), rebuilt by `enriched-markdown/build.mjs`. `provenance.json` records the base commit, each patch's SHA-256, the commit the patches make, the tarball's name and SHA-256, and the SHA-256 of its uncompressed tar.

- `node apps/mobile/deps/enriched-markdown/build.mjs --check` rebuilds it in a temporary folder and compares the result with the record. The tar matches byte for byte. The gzip layer matches when the same zlib compresses it; Node 22 and 26 on Linux agree.
- To change it, add or edit a patch, update its SHA-256 in `provenance.json`, run `build.mjs --record`, then remove the old archive, update the tarball path in `apps/mobile/package.json`, `pnpm-workspace.yaml` and `pnpm-workspace.mobile.yaml`, and run `pnpm install`.
- The build commits each patch with a fixed identity and date, so `t3-fork.json`'s `commit` is the same everywhere. Its `noli` field names the base commit and this build.

The patches:

- `0001-memory-only-image-loading.patch` loads images in memory only, so nothing an inline image shows is written to the device (section 9.3 of `.noli-port/PORT-PLAN.md`). Android's OkHttp client has no disk `Cache`. iOS uses an ephemeral session whose `NSURLCache` has no disk capacity. The fork's `IMAGE_CACHING.md` says the same.

The library is MIT-licensed. Its `LICENSE` ships unchanged in the tarball, and the patches are Noli's modifications. A public fork can replace the patches later, if the owner wants one.

To move to a newer fork commit, set `baseCommit` in `provenance.json`, refresh each patch against it (`git apply` must succeed with no fuzz), and run `build.mjs --record`. The fork's own pack script still names archives after the first eight characters of the commit, here the commit the patches make, so each build has a distinct dependency path without a version bump.
