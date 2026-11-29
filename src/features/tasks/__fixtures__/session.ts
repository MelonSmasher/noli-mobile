/**
 * The project, `forge.cache_context` answer and server info of a
 * `group/noli-mobile` project on a self-hosted GitLab (project 39), with
 * values shaped as the server reports them. Test-only.
 */
import type {
  ForgeAccountState,
  ForgeCacheContext,
  Project,
  ServerInfo,
} from "@melonsmasher/noli-contracts";

export const ORIGIN = "https://git.selfhosted.example";
export const ACCOUNT = "4db97689-2b8b-4681-8fe4-30a138516492";
export const NOLI_MOBILE_ID = "p-noli-mobile";

export const NOLI_MOBILE: Project = {
  id: NOLI_MOBILE_ID,
  name: "noli-mobile",
  path: "/Users/sam/src/noli-mobile",
  is_git: true,
  default_branch: "master",
  revision: 3,
  repository: {
    forge: "gitlab",
    host: "git.selfhosted.example",
    key: "git.selfhosted.example/group/noli-mobile",
    origin: ORIGIN,
    path: "group/noli-mobile",
    remote: "ssh://git@git.selfhosted.example:2222/group/noli-mobile.git",
    stable: { provider: "gitlab", project_id: "39" },
    web_url: "https://git.selfhosted.example/group/noli-mobile",
  },
} as Project;

/** The server's answer for `repository` (it echoes the repository asked about). */
export function cacheContext(projectId = "39", generation = 3): ForgeCacheContext {
  return {
    repository: { origin: ORIGIN, id: { provider: "gitlab", project_id: projectId } },
    account: ACCOUNT,
    authorization_generation: generation,
    binding_generation: 1,
    origin_revision: 2,
    ca_policy: null,
  };
}

/** The workstation's server info with the acting account in `state` at `generation`. */
export function serverInfo(state: ForgeAccountState = "ready", generation = 3): ServerInfo {
  return {
    agent_protocol_version: 1,
    agents: [],
    arch: "aarch64",
    checked_ms: 1_800_000_000_000,
    database: { head: 1, schema_version: 1 },
    forges: [
      {
        origin: {
          id: ORIGIN,
          provider: "gitlab",
          rest_base: `${ORIGIN}/api/v4`,
          revision: 2,
          web_base: ORIGIN,
        },
        accounts: [
          {
            authorization_generation: generation,
            id: ACCOUNT,
            installations: [],
            login: "sam",
            method: "o_auth",
            origin: ORIGIN,
            scope: "this_machine",
            scopes: ["api"],
            state,
            user_id: "35",
            verified_ms: 1_800_000_000_000,
          },
        ],
      },
    ],
    home: "/Users/sam",
    hostname: "workstation",
    model_catalogs: {},
    omp_setup: { update: { can_update: false, checking: false, updating: false } },
    os: "macos",
    server_id: "srv-1",
    server_version: "0.1.0",
    started_ms: 1_800_000_000_000,
    ui_api_version: 1,
    wire_version: 1,
  } as ServerInfo;
}
