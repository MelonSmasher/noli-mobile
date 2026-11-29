import type {
  FileChange,
  ForgeApprovalView,
  ThreadActivity,
  ThreadItem,
  TimelineItem,
  WorkspaceGitState,
  WorkspaceState,
} from "@melonsmasher/noli-contracts";
import {
  createNavigationContainerRef,
  NavigationContainer,
  type NavigationContainerRefWithCurrent,
  type ParamListBase,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement, ReactNode } from "react";

import { AppDataContext } from "../../data/hooks";
import { ThreadScreen } from "../../screens/ThreadScreen";
import { IDLE_LIVE, threadSummary } from "../../storage/testing/fixtures";
import { TestStorage } from "../../storage/testing/harness";
import { forgeView, item } from "../conversation/__fixtures__/timeline";
import { Providers } from "../conversation/__fixtures__/render";
import { ChangesScreen } from "./ChangesScreen";
import { CreateReviewScreen } from "./CreateReviewScreen";
import { MACHINE, startData, THREAD, type RealData } from "./testing/real-data";

/*
 * Changes' return-to-thread paths against the real ThreadScreen with its
 * docked composer: a hunk added from Changes shows as a
 * chip in the thread's editor, and a prepared review's approval shows its
 * decision controls in the dock.
 */

// LegendList mounts rows only after native layout; render every row (the
// keyboard-aware feed list maps onto this one in jest.setup.js).
jest.mock("@legendapp/list/react-native", () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual("react");
  const { View: MockView } = jest.requireActual("react-native");
  return {
    LegendList: forwardRef(function MockList(props: never, ref: unknown) {
      useImperativeHandle(ref, () => ({ scrollToIndex: jest.fn(), scrollToEnd: jest.fn() }));
      const p = props as {
        data: readonly unknown[];
        keyExtractor: (item: unknown) => string;
        renderItem: (info: { item: unknown; index: number }) => ReactElement;
        ListHeaderComponent?: ReactElement | null;
        testID?: string;
      };
      return (
        <MockView testID={p.testID}>
          {p.ListHeaderComponent}
          {p.data.map((entry, index) => (
            <MockView key={p.keyExtractor(entry)}>{p.renderItem({ item: entry, index })}</MockView>
          ))}
        </MockView>
      );
    }),
  };
});

jest.mock("@react-native-menu/menu", () => {
  const { View: MockView } = jest.requireActual("react-native");
  return {
    MenuView: ({ children, testID }: { children: ReactNode; testID?: string }) => (
      <MockView testID={testID}>{children}</MockView>
    ),
  };
});

const TARGET = {
  forge: "gitlab" as const,
  host: "git.example.com",
  key: "git.example.com/team/app",
  path: "team/app",
  remote: "origin",
  origin: "https://git.example.com",
  stable: { provider: "gitlab", project_id: "42" } as never,
  web_url: "https://git.example.com/team/app",
};

const GIT: WorkspaceGitState = {
  is_git: true,
  has_commits: true,
  head: "0123456789abcdef0123456789abcdef01234567",
  branch: "feature",
  default_branch: "main",
  upstream: "origin/feature",
  ahead: 1,
  behind: 0,
  dirty: true,
  remotes: [
    {
      name: "origin",
      fetch_url: "ssh://git@git.example.com/team/app.git",
      push_url: "ssh://git@git.example.com/team/app.git",
      identity: TARGET,
    },
  ],
  target: TARGET,
  checked_ms: 1_760_000_000_000,
};

const FILES: FileChange[] = [{ path: "src/app.ts", kind: "modified", additions: 1, deletions: 1 }];
const WORKSPACE: WorkspaceState = {
  thread_id: THREAD,
  changes: FILES,
  checked_ms: 1,
  content_id: "c1",
  git: GIT,
};
const DIFF = "@@ -1,3 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n const c = 4;\n";

/** A forge approval of thread t1 still waiting for a decision (ThreadScreen.test's fixture). */
function pendingApproval(): ForgeApprovalView {
  const view = forgeView("pending");
  const subject = { kind: "thread", thread_id: THREAD } as const;
  return {
    ...view,
    operation: { ...view.operation, identity: { ...view.operation.identity, subject } },
    approval: {
      ...view.approval,
      binding: {
        ...view.approval.binding,
        owner: { ...view.approval.binding.owner, subject },
        expires_ms: Date.now() + 10 * 60_000,
      },
    },
  };
}

function snapshot(items: TimelineItem[], activity: ThreadActivity = "idle"): ThreadItem {
  return {
    type: "snapshot",
    reason: "initial",
    snapshot: {
      thread: { ...threadSummary(THREAD, 10), activity },
      items,
      before: null,
      live: IDLE_LIVE,
      position: 10,
    },
  } as ThreadItem;
}

const stores: TestStorage[] = [];
afterAll(() => stores.forEach((store) => store.dispose()));

let env: RealData;
beforeEach(async () => {
  const storage = new TestStorage();
  stores.push(storage);
  env = await startData(storage);
  env.reads.set("workspace.diff", () => ({
    result: {
      command: "workspace.diff",
      result: { path: "src/app.ts", diff: DIFF, binary: false },
    },
  }));
  env.reads.set("workspace.refresh_git", () => ({
    result: { command: "workspace.refresh_git", result: GIT },
  }));
  env.reads.set("workspace.git", () => ({ result: { command: "workspace.git", result: GIT } }));
});
afterEach(() => env.stop());

const Stack = createNativeStackNavigator();

async function renderStack() {
  const ref = createNavigationContainerRef<ParamListBase>();
  await render(
    <AppDataContext.Provider value={env.data}>
      <Providers surface={false}>
        <NavigationContainer ref={ref}>
          <Stack.Navigator>
            <Stack.Screen
              name="Thread"
              component={ThreadScreen as never}
              initialParams={{ machine: MACHINE, thread: THREAD }}
            />
            <Stack.Screen name="Changes" component={ChangesScreen as never} />
            <Stack.Screen name="CreateReview" component={CreateReviewScreen as never} />
          </Stack.Navigator>
        </NavigationContainer>
      </Providers>
    </AppDataContext.Provider>,
  );
  await settleAll();
  await act(async () => {
    env.double.send(env.double.latest("thread", THREAD), "thread", [snapshot([])], 10);
  });
  await settleAll();
  return ref;
}

async function settleAll() {
  await act(async () => {
    for (let index = 0; index < 8; index++) {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    }
  });
}

async function openChanges(ref: NavigationContainerRefWithCurrent<ParamListBase>) {
  await act(async () => ref.navigate("Changes", { machine: MACHINE, thread: THREAD }));
  await env.workspace(WORKSPACE);
  await settleAll();
}

it("shows a hunk added from Changes as a review chip in the real thread's editor", async () => {
  const ref = await renderStack();
  await openChanges(ref);
  await act(async () => fireEvent.press(screen.getByTestId("changes.hunk.src/app.ts.0")));
  await settleAll();
  expect(ref.getCurrentRoute()?.name).toBe("Thread");
  expect(screen.getByLabelText("Review context: Diff · src/app.ts")).toBeTruthy();
  expect(env.admitted()).toEqual([]);
});

it("returns a prepared review to the real thread, where its approval shows Decide controls", async () => {
  env.reads.set("forge", () => ({
    result: {
      command: "forge",
      result: {
        op: "cache_context",
        result: {
          account: "acct-1",
          authorization_generation: 3,
          origin_revision: 1,
          repository: { origin: TARGET.origin, id: TARGET.stable },
        },
      },
    } as never,
  }));
  env.dispatches.set("workspace.git_action", () => ({
    result: {
      command: "workspace.git_action",
      result: { state: GIT, approval: pendingApproval() },
    },
  }));
  const ref = await renderStack();
  await openChanges(ref);
  await act(async () => ref.navigate("CreateReview", { machine: MACHINE, thread: THREAD }));
  await act(async () => {
    env.double.send(env.double.latest("server"), "server" as "thread", [
      {
        server_id: env.double.serverId,
        forges: [
          {
            origin: { id: TARGET.origin, provider: "gitlab" },
            accounts: [
              {
                id: "acct-1",
                authorization_generation: "3",
                state: "ready",
                login: "dev",
                origin: TARGET.origin,
                installations: [],
                scopes: [],
                user_id: "1",
                verified_ms: "1",
              },
            ],
          },
        ],
      } as never,
    ]);
  });
  await settleAll();
  await act(async () => fireEvent.press(screen.getByTestId("createReview.submit")));
  await settleAll();
  expect(ref.getCurrentRoute()?.name).toBe("Thread");
  // The server puts the prepared approval on the thread; the dock offers the decision.
  const approval = item("i1", {
    kind: "input",
    request_id: "forge-approval:op-7f3a",
    title: "Approve forge change",
    prompt: { kind: "forge_approval", approval: pendingApproval() },
    state: "live",
    answer: null,
  } as never);
  await act(async () => {
    env.double.send(
      env.double.latest("thread", THREAD),
      "thread",
      [snapshot([approval], "needs_input")],
      11,
    );
  });
  await settleAll();
  expect(screen.getByTestId("composer.dock.forge.approve")).toBeTruthy();
  // Nothing beyond the prepare was sent: the decision is still the user's.
  expect(env.admitted().map((entry) => entry.command.command)).toEqual(["workspace.git_action"]);
});
