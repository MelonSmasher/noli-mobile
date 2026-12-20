import { ReadAloudSettings } from "@noli/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { SYSTEM_LANGUAGE } from "@noli/client-runtime/locales";
import { SavedViewIdentity } from "@noli/client-runtime/saved-views";
import { readSearchQueryHistory } from "@noli/client-runtime/search-query-history";
import {
  PullRequestListControls,
  PullRequestSavedView,
} from "@noli/client-runtime/pull-request-list";
import {
  HostPressureDismissal,
  type HostPressureDismissals,
} from "@noli/client-runtime/host-pressure-dismissals";
import {
  EnvironmentId,
  IssueInvolvement,
  IssueListSort,
  IssueListState,
  ProjectId,
  type ProviderInstanceId,
  PullRequestMergeMethod,
  type SidebarProjectGroupingMode,
} from "@noli/contracts";
import { ToolCallVisibility } from "@noli/contracts/settings";
import type { AndroidNavigationStyle } from "../lib/androidNavigationStyle";
import type { MobileFontId, MobileMonoFontId } from "../lib/fontFamilies";
import type { ComposerEnterBehavior } from "../lib/composerEnterBehavior";
import type { FollowUpBehavior } from "../lib/followUpBehavior";
import type { ReviewDefaultSection } from "../features/review/reviewModel";
import { isMicrophoneKind, type MicrophoneEntry } from "../lib/microphonePriority";
import { isMobileThemeMode, type MobileThemeId, type MobileThemeMode } from "../lib/mobileTheme";
import { sanitizeThemePreferences } from "../features/settings/appearance/openvsx/selection";
import * as MobileDatabase from "./mobile-database";
import * as MobileSecureStorage from "./mobile-secure-storage";
import { MobileStorageDecodeError, MobileStorageEncodeError } from "./mobile-storage";

const PREFERENCES_KEY = "noli.preferences";
const PREFERENCES_FALLBACK_KEY = "noli.preferences.fallback";
const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export { PullRequestListControls, PullRequestSavedView };
const isPullRequestSavedView = Schema.is(PullRequestSavedView);

export const IssueSavedView = Schema.Struct({
  ...SavedViewIdentity.fields,
  query: Schema.String,
  state: IssueListState,
  involvement: IssueInvolvement,
  sort: IssueListSort,
  labels: Schema.Array(Schema.String),
  assignee: Schema.NullOr(
    Schema.Struct({ login: Schema.String, name: Schema.NullOr(Schema.String) }),
  ),
  projectId: Schema.optional(ProjectId),
  projectEnvironmentId: Schema.optional(EnvironmentId),
});
export type IssueSavedView = typeof IssueSavedView.Type;
const isIssueSavedView = Schema.is(IssueSavedView);
const isHostPressureDismissal = Schema.is(HostPressureDismissal);

const ThreadListFilters = Schema.Struct({
  environmentId: Schema.NullOr(EnvironmentId),
  projectKey: Schema.NullOr(Schema.String),
});
export type ThreadListFilters = typeof ThreadListFilters.Type;

const PullRequestListPreferences = Schema.Struct({
  environmentId: Schema.NullOr(Schema.String),
  controls: Schema.Record(Schema.String, PullRequestListControls),
});
export type PullRequestListPreferences = typeof PullRequestListPreferences.Type;

/**
 * The page each workspace tab last showed, reopened when the tab returns with columns. `key` is
 * that page's route key: reopening under the same key reuses the screen a tab kept mounted.
 */
const WorkspaceSelections = Schema.Struct({
  threads: Schema.optional(
    Schema.Struct({
      environmentId: Schema.String,
      threadId: Schema.String,
      key: Schema.optional(Schema.String),
    }),
  ),
  pullRequests: Schema.optional(
    Schema.Struct({
      environmentId: Schema.String,
      projectId: Schema.String,
      repository: Schema.String,
      number: Schema.Number,
      host: Schema.optional(Schema.String),
      key: Schema.optional(Schema.String),
    }),
  ),
  issues: Schema.optional(
    Schema.Struct({
      environmentId: Schema.String,
      projectId: Schema.String,
      tracker: Schema.String,
      host: Schema.optional(Schema.String),
      scope: Schema.String,
      issueKey: Schema.String,
      key: Schema.optional(Schema.String),
    }),
  ),
  settings: Schema.optional(Schema.String),
  settingsKey: Schema.optional(Schema.String),
  /** A draft the threads tab showed after its last chat; only meaningful in its session. */
  threadsDraft: Schema.optional(Schema.Struct({ key: Schema.String, params: Schema.Unknown })),
});
export type WorkspaceSelections = typeof WorkspaceSelections.Type;

const PullRequestActivityVisibility = Schema.Struct({
  bots: Schema.Boolean,
  resolved: Schema.Boolean,
});
export type PullRequestActivityVisibility = typeof PullRequestActivityVisibility.Type;

const isThreadListFilters = Schema.is(ThreadListFilters);
const isPullRequestActivityVisibility = Schema.is(PullRequestActivityVisibility);
const isWorkspaceSelections = Schema.is(WorkspaceSelections);
const isPullRequestListPreferences = Schema.is(PullRequestListPreferences);
const ThreadProject = Schema.Struct({
  environmentId: Schema.NonEmptyString,
  projectId: Schema.NonEmptyString,
});
const isThreadProject = Schema.is(ThreadProject);

export interface Preferences {
  readonly readAloud?: ReadAloudSettings;
  readonly navigationTabOrder?: readonly string[];
  readonly hiddenNavigationTabs?: readonly string[];
  /** Whether pull requests or issues last held the tab bar slot they share. */
  readonly sharedSlotTab?: "pullRequests" | "issues";
  readonly pullRequestHideTestFiles?: boolean;
  readonly pullRequestHideViewedFiles?: boolean;
  /** Which hidden-by-default PR activity is shown: bot comments and resolved or dismissed ones. */
  readonly pullRequestActivityVisibility?: PullRequestActivityVisibility;
  readonly pullRequestMergeMethod?: PullRequestMergeMethod;
  readonly liveActivitiesEnabled?: boolean;
  readonly themeId?: MobileThemeId;
  readonly lightThemeId?: MobileThemeId;
  readonly darkThemeId?: MobileThemeId;
  readonly themeMode?: MobileThemeMode;
  readonly androidNavigationStyle?: AndroidNavigationStyle;
  readonly baseFontSize?: number;
  readonly fontId?: MobileFontId;
  readonly monoFontId?: MobileMonoFontId;
  readonly terminalFontSize?: number | null;
  readonly markdownFontSize?: number;
  readonly codeFontSize?: number | null;
  readonly codeWordBreak?: boolean;
  readonly usageLimitsShowUsed?: boolean;
  readonly mathRenderingEnabled?: boolean;
  /** Unset means on: crash reports are sent unless the user turns them off. */
  readonly crashReportsEnabled?: boolean;
  /** Unset means on: connection traces are sent unless the user turns them off. */
  readonly connectionTracesEnabled?: boolean;
  readonly connectOnboardingOptOutAccounts?: ReadonlyArray<string>;
  /**
   * Set once the first run's first pairing completes, or at launch when machines are paired
   * already. Unset (a fresh install, or after the wipe) opens the first run; forgetting machines
   * leaves it set, so an empty Home then leads to the pairing sheet.
   */
  readonly firstRunCompleted?: boolean;
  /**
   * Radio's settings on this device (on, favourites, last station, volume), as the radio writes
   * them; `features/radio/settings.ts` validates them when the radio reads them.
   */
  readonly radio?: string;
  /**
   * The themes installed from Open VSX, as `features/settings/appearance/openvsx/store.ts` writes
   * them; theme ids name their variants only while they are here.
   */
  readonly themes?: string;
  readonly collapsedProjectGroups?: readonly string[];
  readonly dismissedDatabaseStorageNotices?: readonly string[];
  /** Per host, when the newest Noli Connect device this phone has announced first signed in. */
  readonly connectDevicesSeenThrough?: Readonly<Record<string, number>>;
  readonly hostPressureDismissals?: HostPressureDismissals;
  /** Hardware-keyboard Return behavior in the composer. */
  readonly composerEnterBehavior?: ComposerEnterBehavior;
  readonly followUpBehavior?: FollowUpBehavior;
  readonly reviewDefaultSection?: ReviewDefaultSection;
  /** Unset means off: haptic ticks stay silent until opted in. */
  readonly streamingHapticsEnabled?: boolean;
  /** The client `language` setting: a locale code or "system". Unset means English. */
  readonly language?: string;
  readonly microphones?: ReadonlyArray<MicrophoneEntry>;
  readonly projectGroupingEnabled?: boolean;
  readonly projectGroupingMode?: SidebarProjectGroupingMode;
  readonly toolCallVisibility?: ToolCallVisibility;
  /** Thread list card layout, stored like the web client's `sidebarRowLayout`. */
  readonly threadRowLayout?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly workingShelfEnabled?: boolean;
  readonly boringSidebarEnabled?: boolean;
  /** The kind of question the Workflows tab's Needs you list was last narrowed to. */
  readonly workflowQuestionKind?: string;
  readonly useLastProjectForNewThreads?: boolean;
  readonly lastThreadProject?: typeof ThreadProject.Type;
  readonly modelFavorites?: ReadonlyArray<{
    readonly provider: ProviderInstanceId;
    readonly model: string;
  }>;
  readonly threadListSettledShelfExpanded?: boolean;
  readonly threadListSnoozedShelfExpanded?: boolean;
  readonly threadListWorkingShelfExpanded?: boolean;
  readonly threadListCollapsedProjectFolders?: readonly string[];
  readonly threadListFilters?: ThreadListFilters;
  readonly threadSearchHistory?: ReadonlyArray<string>;
  readonly pullRequestListFilters?: PullRequestListPreferences;
  readonly workspaceSelections?: WorkspaceSelections;
  readonly pullRequestSavedViews?: ReadonlyArray<PullRequestSavedView>;
  readonly issueSavedViews?: ReadonlyArray<IssueSavedView>;
}

export interface PreferencesReset {
  /** False when the stored copy could be read again, so it was kept. */
  readonly reset: boolean;
  readonly preferences: Preferences;
}

export class MobilePreferencesLoadError extends Schema.TaggedError<MobilePreferencesLoadError>()(
  "MobilePreferencesLoadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to load mobile preferences.";
  }
}

export class MobilePreferencesSaveError extends Schema.TaggedError<MobilePreferencesSaveError>()(
  "MobilePreferencesSaveError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to save mobile preferences.";
  }
}

const isMobilePreferencesSaveError = Schema.is(MobilePreferencesSaveError);

/**
 * The database or the fallback could not be read, so the newest stored copy is unknown: never read
 * as empty or as the older copy, which a later save would write over the stored preferences with.
 */
export class MobilePreferencesUnreadable extends Schema.TaggedError<MobilePreferencesUnreadable>()(
  "MobilePreferencesUnreadable",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Mobile preferences are stored but cannot be read now.";
  }
}

interface PreferencesFallback {
  readonly payload: string;
  readonly updatedAt: number;
  readonly preferences: Preferences;
}

export class MobilePreferencesStore extends Context.Service<
  MobilePreferencesStore,
  {
    readonly load: Effect.Effect<Preferences, MobilePreferencesLoadError>;
    readonly savePatch: (
      patch: Partial<Preferences>,
    ) => Effect.Effect<Preferences, MobilePreferencesSaveError>;
    readonly update: (
      transform: (current: Preferences) => Partial<Preferences>,
    ) => Effect.Effect<Preferences, MobilePreferencesSaveError>;
    /**
     * Replaces a stored copy that can't be read with the defaults. Only the user's confirmed reset
     * calls it, and a copy that reads again by then is kept rather than reset.
     */
    readonly reset: Effect.Effect<PreferencesReset, MobilePreferencesSaveError>;
  }
>()("@noli/mobile/persistence/mobile-preferences/MobilePreferencesStore") {}

const isReadAloudSettings = Schema.is(ReadAloudSettings);
const isToolCallVisibility = Schema.is(ToolCallVisibility);
const isPullRequestMergeMethod = Schema.is(PullRequestMergeMethod);

export function sanitizePreferences(parsed: Preferences): Preferences {
  const preferences: {
    readAloud?: ReadAloudSettings;
    navigationTabOrder?: readonly string[];
    hiddenNavigationTabs?: readonly string[];
    sharedSlotTab?: "pullRequests" | "issues";
    pullRequestHideTestFiles?: boolean;
    pullRequestHideViewedFiles?: boolean;
    pullRequestActivityVisibility?: PullRequestActivityVisibility;
    pullRequestMergeMethod?: PullRequestMergeMethod;
    liveActivitiesEnabled?: boolean;
    themeId?: MobileThemeId;
    lightThemeId?: MobileThemeId;
    darkThemeId?: MobileThemeId;
    themeMode?: MobileThemeMode;
    androidNavigationStyle?: AndroidNavigationStyle;
    baseFontSize?: number;
    fontId?: MobileFontId;
    monoFontId?: MobileMonoFontId;
    terminalFontSize?: number | null;
    markdownFontSize?: number;
    codeFontSize?: number | null;
    codeWordBreak?: boolean;
    usageLimitsShowUsed?: boolean;
    mathRenderingEnabled?: boolean;
    crashReportsEnabled?: boolean;
    connectionTracesEnabled?: boolean;
    connectOnboardingOptOutAccounts?: ReadonlyArray<string>;
    firstRunCompleted?: boolean;
    radio?: string;
    themes?: string;
    collapsedProjectGroups?: readonly string[];
    dismissedDatabaseStorageNotices?: readonly string[];
    connectDevicesSeenThrough?: Readonly<Record<string, number>>;
    hostPressureDismissals?: HostPressureDismissals;
    composerEnterBehavior?: ComposerEnterBehavior;
    followUpBehavior?: FollowUpBehavior;
    reviewDefaultSection?: ReviewDefaultSection;
    streamingHapticsEnabled?: boolean;
    language?: string;
    microphones?: ReadonlyArray<MicrophoneEntry>;
    projectGroupingEnabled?: boolean;
    projectGroupingMode?: SidebarProjectGroupingMode;
    toolCallVisibility?: ToolCallVisibility;
    threadRowLayout?: Readonly<Record<string, ReadonlyArray<string>>>;
    workingShelfEnabled?: boolean;
    boringSidebarEnabled?: boolean;
    workflowQuestionKind?: string;
    useLastProjectForNewThreads?: boolean;
    lastThreadProject?: typeof ThreadProject.Type;
    modelFavorites?: Preferences["modelFavorites"];
    threadListSettledShelfExpanded?: boolean;
    threadListSnoozedShelfExpanded?: boolean;
    threadListWorkingShelfExpanded?: boolean;
    threadListCollapsedProjectFolders?: readonly string[];
    threadListFilters?: ThreadListFilters;
    threadSearchHistory?: ReadonlyArray<string>;
    pullRequestListFilters?: PullRequestListPreferences;
    workspaceSelections?: WorkspaceSelections;
    pullRequestSavedViews?: ReadonlyArray<PullRequestSavedView>;
    issueSavedViews?: ReadonlyArray<IssueSavedView>;
  } = {};

  if (isReadAloudSettings(parsed.readAloud)) preferences.readAloud = parsed.readAloud;

  if (Array.isArray(parsed.hiddenNavigationTabs)) {
    preferences.hiddenNavigationTabs = parsed.hiddenNavigationTabs.filter(
      (tab): tab is string => typeof tab === "string",
    );
  }

  if (Array.isArray(parsed.navigationTabOrder)) {
    preferences.navigationTabOrder = parsed.navigationTabOrder.filter(
      (tab): tab is string => typeof tab === "string",
    );
  }

  if (parsed.sharedSlotTab === "pullRequests" || parsed.sharedSlotTab === "issues") {
    preferences.sharedSlotTab = parsed.sharedSlotTab;
  }

  if (typeof parsed.pullRequestHideTestFiles === "boolean") {
    preferences.pullRequestHideTestFiles = parsed.pullRequestHideTestFiles;
  }

  if (typeof parsed.pullRequestHideViewedFiles === "boolean") {
    preferences.pullRequestHideViewedFiles = parsed.pullRequestHideViewedFiles;
  }

  if (isPullRequestActivityVisibility(parsed.pullRequestActivityVisibility)) {
    preferences.pullRequestActivityVisibility = parsed.pullRequestActivityVisibility;
  }

  if (isPullRequestMergeMethod(parsed.pullRequestMergeMethod)) {
    preferences.pullRequestMergeMethod = parsed.pullRequestMergeMethod;
  }

  if (typeof parsed.liveActivitiesEnabled === "boolean") {
    preferences.liveActivitiesEnabled = parsed.liveActivitiesEnabled;
  }
  Object.assign(preferences, sanitizeThemePreferences(parsed));
  if (isMobileThemeMode(parsed.themeMode)) preferences.themeMode = parsed.themeMode;
  if (parsed.androidNavigationStyle === "one-ui" || parsed.androidNavigationStyle === "material") {
    preferences.androidNavigationStyle = parsed.androidNavigationStyle;
  }
  if (typeof parsed.baseFontSize === "number") preferences.baseFontSize = parsed.baseFontSize;
  if (parsed.fontId === "system" || parsed.fontId === "inter") preferences.fontId = parsed.fontId;
  if (parsed.monoFontId === "system" || parsed.monoFontId === "meslo") {
    preferences.monoFontId = parsed.monoFontId;
  }
  if (typeof parsed.terminalFontSize === "number" || parsed.terminalFontSize === null) {
    preferences.terminalFontSize = parsed.terminalFontSize;
  }
  if (typeof parsed.markdownFontSize === "number") {
    preferences.markdownFontSize = parsed.markdownFontSize;
  }
  if (typeof parsed.codeFontSize === "number" || parsed.codeFontSize === null) {
    preferences.codeFontSize = parsed.codeFontSize;
  }
  if (typeof parsed.codeWordBreak === "boolean") preferences.codeWordBreak = parsed.codeWordBreak;
  if (typeof parsed.usageLimitsShowUsed === "boolean")
    preferences.usageLimitsShowUsed = parsed.usageLimitsShowUsed;
  if (typeof parsed.mathRenderingEnabled === "boolean")
    preferences.mathRenderingEnabled = parsed.mathRenderingEnabled;
  if (typeof parsed.crashReportsEnabled === "boolean") {
    preferences.crashReportsEnabled = parsed.crashReportsEnabled;
  }
  if (typeof parsed.connectionTracesEnabled === "boolean") {
    preferences.connectionTracesEnabled = parsed.connectionTracesEnabled;
  }
  if (typeof parsed.firstRunCompleted === "boolean") {
    preferences.firstRunCompleted = parsed.firstRunCompleted;
  }
  // Far above 200 favourite stations; a larger value is dropped, as the radio would ignore it.
  if (typeof parsed.radio === "string" && parsed.radio.length <= 256 * 1024) {
    preferences.radio = parsed.radio;
  }
  if (Array.isArray(parsed.connectOnboardingOptOutAccounts)) {
    preferences.connectOnboardingOptOutAccounts = parsed.connectOnboardingOptOutAccounts.filter(
      (account): account is string => typeof account === "string",
    );
  }
  if (Array.isArray(parsed.collapsedProjectGroups)) {
    preferences.collapsedProjectGroups = parsed.collapsedProjectGroups.filter(
      (key): key is string => typeof key === "string",
    );
  }
  if (Array.isArray(parsed.dismissedDatabaseStorageNotices)) {
    preferences.dismissedDatabaseStorageNotices = parsed.dismissedDatabaseStorageNotices.filter(
      (value): value is string => typeof value === "string",
    );
  }
  if (
    typeof parsed.connectDevicesSeenThrough === "object" &&
    parsed.connectDevicesSeenThrough !== null
  ) {
    preferences.connectDevicesSeenThrough = Object.fromEntries(
      Object.entries(parsed.connectDevicesSeenThrough).filter(
        (entry): entry is [string, number] => typeof entry[1] === "number",
      ),
    );
  }
  if (Array.isArray(parsed.hostPressureDismissals)) {
    preferences.hostPressureDismissals =
      parsed.hostPressureDismissals.filter(isHostPressureDismissal);
  }
  if (parsed.composerEnterBehavior === "send" || parsed.composerEnterBehavior === "newline") {
    preferences.composerEnterBehavior = parsed.composerEnterBehavior;
  }
  if (parsed.followUpBehavior === "queue" || parsed.followUpBehavior === "steer") {
    preferences.followUpBehavior = parsed.followUpBehavior;
  }
  if (
    parsed.reviewDefaultSection === "branch-range" ||
    parsed.reviewDefaultSection === "working-tree" ||
    parsed.reviewDefaultSection === "latest-turn"
  ) {
    preferences.reviewDefaultSection = parsed.reviewDefaultSection;
  }
  if (typeof parsed.streamingHapticsEnabled === "boolean") {
    preferences.streamingHapticsEnabled = parsed.streamingHapticsEnabled;
  }
  if (typeof parsed.language === "string") preferences.language = parsed.language;
  if (Array.isArray(parsed.microphones)) {
    preferences.microphones = parsed.microphones.flatMap((entry): MicrophoneEntry[] => {
      if (typeof entry !== "object" || entry === null || !isMicrophoneKind(entry.kind)) return [];
      if (!("uid" in entry)) return [{ kind: entry.kind }];
      return typeof entry.uid === "string" && typeof entry.name === "string"
        ? [{ kind: entry.kind, uid: entry.uid, name: entry.name }]
        : [];
    });
  }
  if (typeof parsed.projectGroupingEnabled === "boolean") {
    preferences.projectGroupingEnabled = parsed.projectGroupingEnabled;
  }
  if (
    parsed.projectGroupingMode === "repository" ||
    parsed.projectGroupingMode === "repository_path" ||
    parsed.projectGroupingMode === "separate"
  ) {
    preferences.projectGroupingMode = parsed.projectGroupingMode;
  }
  if (isToolCallVisibility(parsed.toolCallVisibility)) {
    preferences.toolCallVisibility = parsed.toolCallVisibility;
  }
  if (typeof parsed.threadRowLayout === "object" && parsed.threadRowLayout !== null) {
    preferences.threadRowLayout = Object.fromEntries(
      Object.entries(parsed.threadRowLayout).flatMap(([line, ids]) =>
        Array.isArray(ids) ? [[line, ids.filter((id) => typeof id === "string")]] : [],
      ),
    );
  }
  if (typeof parsed.workingShelfEnabled === "boolean") {
    preferences.workingShelfEnabled = parsed.workingShelfEnabled;
  }
  if (typeof parsed.boringSidebarEnabled === "boolean") {
    preferences.boringSidebarEnabled = parsed.boringSidebarEnabled;
  }
  if (typeof parsed.workflowQuestionKind === "string") {
    preferences.workflowQuestionKind = parsed.workflowQuestionKind;
  }
  if (typeof parsed.useLastProjectForNewThreads === "boolean") {
    preferences.useLastProjectForNewThreads = parsed.useLastProjectForNewThreads;
  }
  if (isThreadProject(parsed.lastThreadProject)) {
    preferences.lastThreadProject = parsed.lastThreadProject;
  }
  if (Array.isArray(parsed.modelFavorites)) {
    preferences.modelFavorites = parsed.modelFavorites.filter(
      (favorite) =>
        typeof favorite === "object" &&
        favorite !== null &&
        typeof favorite.provider === "string" &&
        favorite.provider.length > 0 &&
        typeof favorite.model === "string" &&
        favorite.model.trim().length > 0,
    );
  }
  if (typeof parsed.threadListSettledShelfExpanded === "boolean") {
    preferences.threadListSettledShelfExpanded = parsed.threadListSettledShelfExpanded;
  }
  if (typeof parsed.threadListSnoozedShelfExpanded === "boolean") {
    preferences.threadListSnoozedShelfExpanded = parsed.threadListSnoozedShelfExpanded;
  }
  if (typeof parsed.threadListWorkingShelfExpanded === "boolean") {
    preferences.threadListWorkingShelfExpanded = parsed.threadListWorkingShelfExpanded;
  }
  if (Array.isArray(parsed.threadListCollapsedProjectFolders)) {
    preferences.threadListCollapsedProjectFolders = [
      ...new Set(
        parsed.threadListCollapsedProjectFolders.filter(
          (key): key is string => typeof key === "string" && key.length > 0,
        ),
      ),
    ];
  }
  if (isThreadListFilters(parsed.threadListFilters)) {
    preferences.threadListFilters = parsed.threadListFilters;
  }
  if (Array.isArray(parsed.threadSearchHistory)) {
    preferences.threadSearchHistory = readSearchQueryHistory(parsed.threadSearchHistory);
  }
  if (isPullRequestListPreferences(parsed.pullRequestListFilters)) {
    preferences.pullRequestListFilters = parsed.pullRequestListFilters;
  }
  if (isWorkspaceSelections(parsed.workspaceSelections)) {
    preferences.workspaceSelections = parsed.workspaceSelections;
  }
  if (Array.isArray(parsed.pullRequestSavedViews)) {
    preferences.pullRequestSavedViews = parsed.pullRequestSavedViews.filter(isPullRequestSavedView);
  }
  if (Array.isArray(parsed.issueSavedViews)) {
    preferences.issueSavedViews = parsed.issueSavedViews.filter(isIssueSavedView);
  }
  return preferences;
}

const make = Effect.fn("MobilePreferencesStore.make")(function* () {
  const database = yield* MobileDatabase.MobileDatabase;
  const secureStorage = yield* MobileSecureStorage.MobileSecureStorage;
  const lock = yield* Semaphore.make(1);
  const lastUpdatedAt = yield* Ref.make(0);

  const parsePayload = (raw: string | null): Preferences | null => {
    if (raw === null || !raw.trim()) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      console.warn(
        "[mobile-storage] ignored invalid JSON",
        new MobileStorageDecodeError({ key: PREFERENCES_KEY, cause }),
      );
      return null;
    }
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Preferences)
      : null;
  };

  const parseFallback = (raw: string | null): PreferencesFallback | null => {
    if (raw === null || !raw.trim()) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      console.warn(
        "[mobile-storage] ignored invalid JSON",
        new MobileStorageDecodeError({ key: PREFERENCES_FALLBACK_KEY, cause }),
      );
      return null;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("payload" in parsed) ||
      typeof parsed.payload !== "string" ||
      !("updatedAt" in parsed) ||
      typeof parsed.updatedAt !== "number"
    ) {
      return null;
    }
    const preferences = parsePayload(parsed.payload);
    return preferences === null
      ? null
      : { payload: parsed.payload, updatedAt: parsed.updatedAt, preferences };
  };

  const encode = Effect.fn("MobilePreferencesStore.encode")(function* (
    key: string,
    value: unknown,
  ) {
    return yield* encodeJson(value).pipe(
      Effect.mapError((cause) => new MobileStorageEncodeError({ key, cause })),
    );
  });

  const nextUpdatedAt = Ref.modify(lastUpdatedAt, (last) => {
    const next = Math.max(Date.now(), last + 1);
    return [next, next] as const;
  });

  const overwriteFallback = (payload: string, updatedAt: number) =>
    encode(PREFERENCES_FALLBACK_KEY, { payload, updatedAt }).pipe(
      Effect.flatMap((fallback) => secureStorage.setItem(PREFERENCES_FALLBACK_KEY, fallback)),
      Effect.catch((cause) =>
        Effect.logWarning("Could not overwrite the mobile preferences fallback.").pipe(
          Effect.annotateLogs({ cause }),
        ),
      ),
    );

  // Once the database holds the newest copy, the fallback goes. One that can't be removed is
  // overwritten with that copy instead (unless it holds it already), so it can't stand in later
  // with older preferences.
  const retireFallback = (payload: string, updatedAt: number, holdsIt = false) =>
    secureStorage
      .removeItem(PREFERENCES_FALLBACK_KEY)
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not remove the mobile preferences fallback.").pipe(
            Effect.annotateLogs({ error }),
            Effect.andThen(holdsIt ? Effect.void : overwriteFallback(payload, updatedAt)),
          ),
        ),
      );

  const saveJson = Effect.fn("MobilePreferencesStore.saveJson")(function* (
    payload: string,
    updatedAt?: number,
    // While the database can't be read, the fallback is the copy loads read: a database write
    // that succeeds keeps it current rather than removing it.
    databaseReadable = true,
  ) {
    const timestamp = updatedAt ?? (yield* nextUpdatedAt);
    yield* Ref.update(lastUpdatedAt, (last) => Math.max(last, timestamp));
    const databaseResult = yield* Effect.result(database.savePreferencesJson(payload, timestamp));
    if (databaseResult._tag === "Failure" || !databaseReadable) {
      if (databaseResult._tag === "Failure") {
        yield* Effect.logWarning(
          "Database unavailable; saving preferences to secure storage.",
        ).pipe(Effect.annotateLogs({ cause: databaseResult.failure }));
      }
      const fallback = yield* encode(PREFERENCES_FALLBACK_KEY, { payload, updatedAt: timestamp });
      yield* secureStorage.setItem(PREFERENCES_FALLBACK_KEY, fallback);
      return;
    }
    yield* retireFallback(payload, timestamp);
  });

  const loadState = Effect.gen(function* () {
    const databaseResult = yield* Effect.result(database.loadPreferencesJson);
    const databaseAvailable = databaseResult._tag === "Success";
    const storedJson = databaseAvailable
      ? databaseResult.success
      : Option.none<MobileDatabase.StoredPreferencesJson>();
    if (databaseResult._tag === "Failure") {
      yield* Effect.logWarning("Database unavailable; loading fallback preferences.").pipe(
        Effect.annotateLogs({ cause: databaseResult.failure }),
      );
    }

    const fallbackResult = yield* Effect.result(secureStorage.getItem(PREFERENCES_FALLBACK_KEY));
    // A fallback that can't be inspected may be newer than the database's copy, and the next
    // database save would remove it unread.
    if (fallbackResult._tag === "Failure") {
      return yield* new MobilePreferencesUnreadable({ cause: fallbackResult.failure });
    }
    const fallbackJson = fallbackResult.success;

    const fallback = parseFallback(fallbackJson);
    // Unreadable, not absent: with no database read and no fallback, a load must fail. Empty
    // preferences here would be saved over the stored ones by the next change. (The legacy key
    // below is older than the database's copy, so it can't stand in for it either.)
    if (databaseResult._tag === "Failure" && fallback === null) {
      return yield* new MobilePreferencesUnreadable({ cause: databaseResult.failure });
    }
    const storedPreferences = Option.isSome(storedJson)
      ? parsePayload(storedJson.value.payload)
      : null;
    const fallbackIsNewer =
      fallback !== null &&
      (storedPreferences === null ||
        (Option.isSome(storedJson) && fallback.updatedAt > storedJson.value.updatedAt));

    let parsed: Preferences | null = null;
    if (fallbackIsNewer) {
      parsed = fallback.preferences;
      yield* Ref.update(lastUpdatedAt, (last) => Math.max(last, fallback.updatedAt));
      if (databaseAvailable) yield* saveJson(fallback.payload, fallback.updatedAt);
    } else if (storedPreferences !== null && Option.isSome(storedJson)) {
      parsed = storedPreferences;
      yield* Ref.update(lastUpdatedAt, (last) => Math.max(last, storedJson.value.updatedAt));
      if (fallbackJson !== null) {
        const { payload, updatedAt } = storedJson.value;
        const holdsIt = fallback?.payload === payload && fallback.updatedAt === updatedAt;
        yield* retireFallback(payload, updatedAt, holdsIt);
      }
    }

    if (parsed === null) {
      const legacyJson = yield* secureStorage.getItem(PREFERENCES_KEY);
      const legacyPreferences = parsePayload(legacyJson);
      parsed = legacyPreferences;
      if (legacyJson !== null && legacyPreferences !== null && databaseAvailable) {
        yield* saveJson(legacyJson);
        yield* secureStorage
          .removeItem(PREFERENCES_KEY)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not remove migrated mobile preferences.").pipe(
                Effect.annotateLogs({ error }),
              ),
            ),
          );
      }
    }

    return {
      preferences: parsed === null ? {} : sanitizePreferences(parsed),
      databaseReadable: databaseAvailable,
    };
  });
  const loadUnlocked = loadState.pipe(Effect.map((state) => state.preferences));

  const load = lock
    .withPermits(1)(loadUnlocked)
    .pipe(Effect.mapError((cause) => new MobilePreferencesLoadError({ cause })));

  const update = Effect.fn("MobilePreferencesStore.update")(
    (transform: (current: Preferences) => Partial<Preferences>) =>
      lock
        .withPermits(1)(
          Effect.gen(function* () {
            const { preferences: current, databaseReadable } = yield* loadState;
            const patch = yield* Effect.try({
              try: () => transform(current),
              catch: (cause) => new MobilePreferencesSaveError({ cause }),
            });
            const next: Preferences = { ...current, ...patch };
            const payload = yield* encode(PREFERENCES_KEY, next);
            yield* saveJson(payload, undefined, databaseReadable);
            return next;
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            isMobilePreferencesSaveError(cause) ? cause : new MobilePreferencesSaveError({ cause }),
          ),
        ),
  );

  // The first run stays completed, so Welcome doesn't reopen (an empty Home still leads to
  // pairing), and the language follows the device, as it did while the copy couldn't be read.
  const resetPreferences: Preferences = { firstRunCompleted: true, language: SYSTEM_LANGUAGE };
  const reset = lock
    .withPermits(1)(
      Effect.gen(function* () {
        // A copy that reads again by the time the user confirms is theirs: kept, never reset.
        const current = yield* Effect.result(loadUnlocked);
        if (current._tag === "Success") return { reset: false, preferences: current.success };
        const payload = yield* encode(PREFERENCES_KEY, resetPreferences);
        // The fallback too, however the copy was unreadable: it reads while the database can't.
        yield* saveJson(payload, undefined, false);
        // Reset only once the defaults read back.
        return { reset: true, preferences: yield* loadUnlocked };
      }),
    )
    .pipe(Effect.mapError((cause) => new MobilePreferencesSaveError({ cause })));

  return MobilePreferencesStore.of({
    load,
    update,
    savePatch: Effect.fn("MobilePreferencesStore.savePatch")((patch) => update(() => patch)),
    reset,
  });
});

export const layer = Layer.effect(MobilePreferencesStore, make());
