// apps/mobile/app.config.ts imports this path, as upstream's app sits in upstream's monorepo. Noli's
// copy is upstream's, renamed; its paths are relative to the repository root (`assets/...`),
// which the root `assets` symlink serves.
export * from "../../noli/scripts/lib/brand-assets.ts";
