import {
  authScopeResponse,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
} from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import { canSavePlan } from "./planSave";

// As the server answers: legacy scopes plus the exact permissions (authScopeResponse). A chat-only
// Mesh session's permissions leave file writes out.
const session = (permissions: Parameters<typeof authScopeResponse>[0]): AuthSessionState => ({
  authenticated: true,
  ...authScopeResponse(permissions),
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "session",
  },
});

describe("saving a proposed plan to the workspace", () => {
  it("is refused to a chat-only session, which can't write files", () => {
    const chatOnly = session([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    expect(canSavePlan(chatOnly, "/work/repo")).toBe(false);
    // Reading files isn't enough either.
    expect(canSavePlan(session([AuthFilesystemReadScope]), "/work/repo")).toBe(false);
  });

  it("is allowed with filesystem:write and a workspace", () => {
    const full = session([AuthOrchestrationOperateScope, AuthFilesystemWriteScope]);
    expect(canSavePlan(full, "/work/repo")).toBe(true);
    expect(canSavePlan(full, null)).toBe(false);
  });

  it("is refused until the session is known", () => {
    expect(canSavePlan(null, "/work/repo")).toBe(false);
  });

  it("falls back to legacy scopes from an old server, where operating implies writing files", () => {
    const legacy: AuthSessionState = {
      authenticated: true,
      scopes: [AuthOrchestrationOperateScope],
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
    };
    expect(canSavePlan(legacy, "/work/repo")).toBe(true);
  });
});
