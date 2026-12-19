import {
  AuthFilesystemWriteScope,
  sessionGrantsScope,
  type AuthSessionState,
} from "@noli/contracts";

/**
 * Whether a proposed plan can be saved into the thread's workspace. Saving writes a file, so the
 * session needs `filesystem:write`, which a chat-only phone's session doesn't have. The write
 * command's own `permissionAtom` can't tell: it isn't client-guarded, so it always says yes.
 */
export function canSavePlan(
  session: AuthSessionState | null,
  workspaceRoot: string | null | undefined,
): boolean {
  return (
    session !== null &&
    Boolean(workspaceRoot) &&
    sessionGrantsScope(session, AuthFilesystemWriteScope)
  );
}
