/**
 * Every route in the screen map with a link that opens it and
 * the testID its body carries. The nav-map tests (Jest, Maestro
 * e2e/nav-map.yaml, XCUITest) walk this list, so a route added to the
 * navigator without an entry here fails them.
 */
export interface RouteMapEntry {
  /** Leaf route name in the navigator. */
  readonly route: string;
  /** Path after the variant scheme, e.g. `thread/workstation/t1`. */
  readonly path: string;
  readonly testID: string;
}

/** A machine and thread that are never paired: links resolve, data does not. */
export const SAMPLE = { machine: "workstation", thread: "t1", child: "c1" } as const;
const T = `thread/${SAMPLE.machine}/${SAMPLE.thread}`;
const P = `tasks/${SAMPLE.machine}/noli`;
/** An exact commit for CI links (`forge.ci` takes 40 or 64 hex digits). */
const SHA = "0123456789abcdef0123456789abcdef01234567";

export const ROUTE_MAP: readonly RouteMapEntry[] = [
  { route: "Home", path: "", testID: "home.screen" },
  { route: "Thread", path: T, testID: "thread.screen" },
  { route: "ChildThread", path: `${T}/child/${SAMPLE.child}`, testID: "child.screen" },
  { route: "SessionSheet", path: `${T}/session`, testID: "session.sheet" },
  { route: "Agents", path: `${T}/agents`, testID: "agents.sheet" },
  { route: "Changes", path: `${T}/changes`, testID: "changes.screen" },
  { route: "ChangesFiles", path: `${T}/changes/files`, testID: "changesFiles.sheet" },
  { route: "CreateReview", path: `${T}/changes/review`, testID: "createReview.sheet" },
  { route: "Terminal", path: `${T}/terminal`, testID: "terminal.screen" },
  { route: "AttachmentViewer", path: `${T}/attachment/a1`, testID: "attachment.screen" },
  { route: "Tasks", path: P, testID: "tasks.screen" },
  { route: "TaskIssue", path: `${P}/issues/12`, testID: "taskIssue.screen" },
  { route: "TaskAttempt", path: `${P}/attempts/a1`, testID: "taskAttempt.screen" },
  { route: "TaskBoard", path: `${P}/board`, testID: "taskBoard.screen" },
  { route: "TaskReview", path: `${P}/reviews/15`, testID: "taskReview.screen" },
  { route: "TaskCi", path: `${P}/ci/${SHA}`, testID: "taskCi.screen" },
  { route: "TaskCiLog", path: `${P}/ci/${SHA}/log`, testID: "taskCiLog.screen" },
  { route: "ForgeApprovals", path: "approvals", testID: "forgeApprovals.screen" },
  {
    route: "ForgeApproval",
    path: `approvals/${SAMPLE.machine}/op1`,
    testID: "forgeApproval.screen",
  },
  { route: "NewThreadMachine", path: "new", testID: "newThread.machine" },
  { route: "NewThreadProject", path: `new/${SAMPLE.machine}`, testID: "newThread.project" },
  { route: "NewThreadDraft", path: `new/${SAMPLE.machine}/draft/noli`, testID: "newThread.draft" },
  { route: "SettingsHome", path: "settings", testID: "settings.screen" },
  { route: "Appearance", path: "settings/appearance", testID: "appearance.screen" },
  { route: "Machines", path: "settings/machines", testID: "machines.screen" },
  { route: "Machine", path: `settings/machines/${SAMPLE.machine}`, testID: "machine.screen" },
  {
    route: "ConnectionLog",
    path: `settings/machines/${SAMPLE.machine}/log`,
    testID: "connectionLog.screen",
  },
  { route: "Metrics", path: "settings/metrics", testID: "metrics.screen" },
  { route: "TaskProjects", path: "settings/tasks", testID: "taskProjects.screen" },
  { route: "Radio", path: "settings/radio", testID: "radioSettings.screen" },
  { route: "Voice", path: "settings/voice", testID: "voiceSettings.screen" },
  { route: "VoiceLanguages", path: "settings/voice/languages", testID: "voiceLanguages.screen" },
  { route: "Privacy", path: "settings/privacy", testID: "privacy.screen" },
  { route: "Storage", path: "settings/storage", testID: "storage.screen" },
  { route: "ArchivedThreads", path: "settings/archived", testID: "archived.screen" },
  { route: "About", path: "settings/about", testID: "about.screen" },
  { route: "Licences", path: "settings/about/licences", testID: "licences.list" },
  {
    route: "Licence",
    path: "settings/about/licences/npm/react-native/0.88.1",
    testID: "licence.text",
  },
  { route: "RadioPlayer", path: "radio", testID: "radio.sheet" },
  { route: "Onboarding", path: "welcome", testID: "onboarding.screen" },
  { route: "Pair", path: "pair", testID: "pair.sheet" },
  { route: "Share", path: "share", testID: "share.sheet" },
  { route: "NotFound", path: "no/such/route", testID: "notFound.screen" },
];
