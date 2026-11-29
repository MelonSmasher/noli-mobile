import { createStaticNavigation, type StaticParamList } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";

import { AboutScreen } from "../screens/AboutScreen";
import { AppearanceScreen } from "../screens/AppearanceScreen";
import { HomeHeaderActions, HomeScreen } from "../screens/HomeScreen";
import { LicenceScreen } from "../screens/LicenceScreen";
import { LicencesScreen } from "../screens/LicencesScreen";
import { OnboardingScreen, PairScreen } from "../screens/OnboardingRoutes";
import { RadioSettingsScreen } from "../features/radio/RadioSettingsScreen";
import { VoiceLanguagesScreen, VoiceSettingsScreen } from "../features/voice/VoiceSettingsScreen";
import { RadioPlayerScreen } from "../screens/RadioPlayerScreen";
import {
  ArchivedThreadsScreen,
  ConnectionLogScreen,
  MachineScreen,
  MachinesScreen,
  MetricsScreen,
  PrivacyScreen,
  SettingsScreen,
  StorageScreen,
  TaskProjectsScreen,
} from "../screens/SettingsRoutes";
import {
  AgentsSheetScreen,
  AttachmentViewerScreen,
  ChangesFilesScreen,
  ChangesScreen,
  CreateReviewScreen,
  SessionSheetScreen,
  TerminalScreen,
} from "../screens/ThreadRoutes";
import { ChildThreadScreen, ThreadScreen } from "../screens/ThreadScreen";
import {
  NewThreadDraftScreen,
  NewThreadMachineScreen,
  NewThreadProjectScreen,
  NotFoundScreen,
  TasksScreen,
} from "../screens/WorkspaceRoutes";
import { ShareSheetScreen } from "../features/sharing/ShareSheet";
import { ApprovalScreen } from "../features/tasks/screens/ApprovalScreen";
import { ApprovalsScreen } from "../features/tasks/screens/ApprovalsScreen";
import { AttemptScreen } from "../features/tasks/screens/AttemptScreen";
import { BoardScreen } from "../features/tasks/screens/BoardScreen";
import { CiLogScreen } from "../features/tasks/screens/CiLogScreen";
import { CiScreen } from "../features/tasks/screens/CiScreen";
import { IssueScreen } from "../features/tasks/screens/IssueScreen";
import { ReviewScreen } from "../features/tasks/screens/ReviewScreen";
import { EXTRA_ROUTES, type ExtraRoute } from "./extensions";
import { HomeTitle } from "./HomeTitle";
import { linkGuarded } from "./LinkGuard";
import {
  FULL_SCREEN_MODAL,
  GLASS_HEADER,
  SHEET_STACK,
  SOLID_HEADER,
  formSheet,
  stackScreenOptions,
} from "./options";
import { SheetCloseButton } from "./SheetCloseButton";

const registered: Readonly<Record<string, ExtraRoute>> = EXTRA_ROUTES;
const extraScreens = Object.fromEntries(
  Object.entries(registered).map(([name, route]) => [
    name,
    {
      screen: route.screen,
      options: { ...route.options, title: route.title },
      linking: name,
      // Static `if`: a disabled route is not registered at all.
      if: () => route.enabled !== false,
    },
  ]),
) as {
  [K in keyof typeof EXTRA_ROUTES]: {
    screen: (typeof EXTRA_ROUTES)[K]["screen"];
    options: { title: string };
    linking: string;
    if: () => boolean;
  };
};

/**
 * A sheet's first screen: the close button and no back arrow. Native-stack
 * shows a back arrow on a nested stack's first screen whenever the parent
 * stack can go back, so a sheet root over Home would show both.
 */
const SHEET_ROOT = { headerBackVisible: false, headerRight: () => <SheetCloseButton /> } as const;

/** Settings: a sheet holding its own stack (T3 SettingsSheet). */
const SettingsStack = createNativeStackNavigator({
  screenOptions: stackScreenOptions,
  screens: {
    SettingsHome: {
      screen: SettingsScreen,
      linking: "",
      options: { title: "Settings", ...SHEET_ROOT },
    },
    Appearance: {
      screen: AppearanceScreen,
      linking: "appearance",
      options: { title: "Appearance" },
    },
    Machines: {
      screen: MachinesScreen,
      linking: "machines",
      options: { title: "Machines & Noli Mesh" },
    },
    Machine: {
      screen: MachineScreen,
      linking: "machines/:machine",
      options: { title: "Machine" },
    },
    ConnectionLog: {
      screen: ConnectionLogScreen,
      linking: "machines/:machine/log",
      options: { title: "Connection log" },
    },
    Metrics: {
      screen: MetricsScreen,
      linking: "metrics",
      // Home's top bar opens Metrics as the sheet's only screen;
      // there it closes the sheet as Settings does.
      options: ({ navigation }) => ({
        title: "Metrics",
        ...(navigation.getState().index === 0 ? SHEET_ROOT : {}),
      }),
    },
    TaskProjects: { screen: TaskProjectsScreen, linking: "tasks", options: { title: "Tasks" } },
    Radio: { screen: RadioSettingsScreen, linking: "radio", options: { title: "Radio" } },
    Voice: { screen: VoiceSettingsScreen, linking: "voice", options: { title: "Voice" } },
    VoiceLanguages: {
      screen: VoiceLanguagesScreen,
      linking: "voice/languages",
      options: { title: "Language" },
    },
    Privacy: { screen: PrivacyScreen, linking: "privacy", options: { title: "Privacy" } },
    Storage: { screen: StorageScreen, linking: "storage", options: { title: "Storage & cache" } },
    ArchivedThreads: {
      screen: ArchivedThreadsScreen,
      linking: "archived",
      options: { title: "Archived threads" },
    },
    About: { screen: AboutScreen, linking: "about", options: { title: "About" } },
    Licences: {
      screen: LicencesScreen,
      linking: "about/licences",
      options: { title: "Open source licences" },
    },
    Licence: {
      screen: LicenceScreen,
      linking: "about/licences/:kind/:name/:version",
      options: { title: "Licence" },
    },
    ...extraScreens,
  },
});

/** New thread: Machine → Project → composer-first Draft, in one sheet. */
const NewThreadStack = createNativeStackNavigator({
  screenOptions: stackScreenOptions,
  screens: {
    NewThreadMachine: {
      screen: NewThreadMachineScreen,
      linking: "",
      options: { title: "New thread", ...SHEET_ROOT },
    },
    NewThreadProject: {
      screen: linkGuarded(NewThreadProjectScreen),
      linking: ":machine",
      options: { title: "Project" },
    },
    NewThreadDraft: {
      screen: linkGuarded(NewThreadDraftScreen),
      linking: ":machine/draft/:project?",
      options: { title: "Draft" },
    },
  },
});

/**
 * The screen map: one native stack, sheets, no tab bar or
 * bottom status bar. Portrait phone in v1; #8 adds splits through
 * ui/layout without changing these routes.
 */
export const RootStack = createNativeStackNavigator({
  // Keeps Home under a deep-linked thread (T3 `App.tsx:42-46`).
  initialRouteName: "Home",
  screenOptions: stackScreenOptions,
  screens: {
    Home: {
      screen: HomeScreen,
      linking: "",
      // The wordmark is the left item, not the title: a centred title moves
      // with the right item's width, which grows while the radio button shows
      // its waveform. Search, filters and New thread
      // are at the bottom (HomeScreen).
      options: {
        ...GLASS_HEADER,
        title: "",
        headerLeft: HomeTitle,
        headerLeftBackgroundVisible: false,
        headerRight: HomeHeaderActions,
      },
    },
    Thread: {
      screen: linkGuarded(ThreadScreen),
      linking: "thread/:machine/:thread",
      // The timeline scrolls under the glass bar; a hard edge keeps it from
      // showing through behind the title and buttons.
      options: { ...GLASS_HEADER, scrollEdgeEffects: { top: "hard" } },
    },
    ChildThread: {
      screen: linkGuarded(ChildThreadScreen),
      linking: "thread/:machine/:thread/child/:child",
      // The child's own header replaces this once its machine is paired.
      options: { ...GLASS_HEADER, title: "Sub-agent" },
    },
    SessionSheet: {
      screen: linkGuarded(SessionSheetScreen),
      linking: "thread/:machine/:thread/session",
      options: formSheet(),
    },
    Agents: {
      screen: linkGuarded(AgentsSheetScreen),
      linking: "thread/:machine/:thread/agents",
      options: formSheet(),
    },
    Changes: {
      screen: linkGuarded(ChangesScreen),
      linking: "thread/:machine/:thread/changes",
      options: { ...GLASS_HEADER, title: "Changes" },
    },
    ChangesFiles: {
      screen: linkGuarded(ChangesFilesScreen),
      linking: "thread/:machine/:thread/changes/files",
      options: formSheet(),
    },
    CreateReview: {
      screen: linkGuarded(CreateReviewScreen),
      linking: "thread/:machine/:thread/changes/review",
      options: formSheet(),
    },
    Terminal: {
      screen: linkGuarded(TerminalScreen),
      linking: "thread/:machine/:thread/terminal",
      options: { ...SOLID_HEADER, title: "Terminal" },
    },
    AttachmentViewer: {
      screen: linkGuarded(AttachmentViewerScreen),
      linking: "thread/:machine/:thread/attachment/:attachment",
      options: FULL_SCREEN_MODAL,
    },
    Tasks: {
      screen: linkGuarded(TasksScreen),
      linking: "tasks/:machine/:project",
      options: { ...GLASS_HEADER, title: "Tasks" },
    },
    TaskIssue: {
      screen: linkGuarded(IssueScreen),
      linking: "tasks/:machine/:project/issues/:number",
      options: { ...GLASS_HEADER, title: "Issue" },
    },
    TaskAttempt: {
      screen: linkGuarded(AttemptScreen),
      linking: "tasks/:machine/:project/attempts/:attempt",
      options: { ...GLASS_HEADER, title: "Attempt" },
    },
    TaskBoard: {
      screen: linkGuarded(BoardScreen),
      linking: "tasks/:machine/:project/board",
      options: { ...GLASS_HEADER, title: "Board" },
    },
    TaskReview: {
      screen: linkGuarded(ReviewScreen),
      linking: "tasks/:machine/:project/reviews/:number",
      options: { ...GLASS_HEADER, title: "Review" },
    },
    TaskCi: {
      screen: linkGuarded(CiScreen),
      linking: "tasks/:machine/:project/ci/:sha",
      options: { ...GLASS_HEADER, title: "CI" },
    },
    TaskCiLog: {
      screen: linkGuarded(CiLogScreen),
      linking: "tasks/:machine/:project/ci/:sha/log",
      options: { ...GLASS_HEADER, title: "Job log" },
    },
    ForgeApprovals: {
      screen: ApprovalsScreen,
      linking: "approvals",
      options: { ...GLASS_HEADER, title: "Forge approvals" },
    },
    ForgeApproval: {
      screen: linkGuarded(ApprovalScreen),
      linking: "approvals/:machine/:operation",
      options: { ...GLASS_HEADER, title: "Approval" },
    },
    NewThread: { screen: NewThreadStack, linking: "new", options: SHEET_STACK },
    Settings: { screen: SettingsStack, linking: "settings", options: SHEET_STACK },
    RadioPlayer: { screen: RadioPlayerScreen, linking: "radio", options: formSheet() },
    Onboarding: { screen: OnboardingScreen, linking: "welcome", options: FULL_SCREEN_MODAL },
    Pair: { screen: PairScreen, linking: "pair", options: formSheet() },
    // Share to draft: the extension and Android's share intent open it.
    Share: { screen: ShareSheetScreen, linking: "share", options: formSheet() },
    NotFound: {
      screen: NotFoundScreen,
      linking: "*",
      options: { ...GLASS_HEADER, title: "Not found" },
    },
  },
});

export type RootStackParamList = StaticParamList<typeof RootStack>;

declare module "@react-navigation/core" {
  // Module augmentation requires an interface; it carries the static stack's types.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface RootNavigator extends ReactNavigationRoot {}
}
type ReactNavigationRoot = typeof RootStack;

export const Navigation = createStaticNavigation(RootStack);
