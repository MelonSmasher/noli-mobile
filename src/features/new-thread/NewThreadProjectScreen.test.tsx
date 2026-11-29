import { act, fireEvent, screen } from "@testing-library/react-native";

import { threadSummary } from "../../storage/testing/fixtures";
import { matchesProjectSearch } from "./model/projects";
import { renderFlow, settle, startData, type RealData } from "./testing/real-data";

let h: RealData;
afterEach(async () => {
  await h.stop();
  h.storage.dispose();
});

async function press(testID: string) {
  await act(async () => fireEvent.press(screen.getByTestId(testID)));
  await settle();
}

/** Picks an item from the header's "+" menu, as UIMenu / PopupMenu report it. */
async function chooseAdd(id: string) {
  await act(async () => {
    fireEvent(screen.getByTestId("newThread.addMenu"), "pressAction", {
      nativeEvent: { event: id },
    });
  });
  await settle();
}

describe("adding a project", () => {
  it("opens the thread a new folder's project starts with, past the panel's Back guard", async () => {
    h = await startData();
    h.reads.set("fs.list_folders", () => ({
      result: {
        command: "fs.list_folders",
        result: { path: "/home/dev", parent: "/home", entries: [] },
      },
    }));
    h.dispatches.push({
      result: {
        command: "projects.add",
        result: {
          project: { id: "p-new", name: "fresh", path: "/home/dev", is_git: true, revision: 1 },
          thread: threadSummary("t-fresh", 1, { project_id: "p-new" }),
        },
      },
    });
    await renderFlow(h.data, "NewThreadProject", { machine: "mac" });
    // T3's "+" in the header holds the ways to add a project.
    expect(screen.getByTestId("newThread.add").props.accessibilityLabel).toBe("Add project");
    await chooseAdd("folder");
    await press("newThread.folder.add");

    expect(h.admitted()).toEqual(["projects.add"]);
    expect(screen.getByTestId("probe.thread").props.children).toBe("mac/t-fresh");
  });

  it("puts No project first and offers the folder panel from the empty list", async () => {
    h = await startData();
    h.reads.set("fs.list_folders", () => ({
      result: {
        command: "fs.list_folders",
        result: { path: "/home/dev", parent: "/home", entries: [] },
      },
    }));
    await renderFlow(h.data, "NewThreadProject", { machine: "mac" });
    expect(screen.getByText("No project")).toBeOnTheScreen();
    expect(screen.getByText("Start a thread without a project")).toBeOnTheScreen();
    await press("newThread.emptyAdd");
    expect(screen.getByTestId("newThread.folder.add")).toBeOnTheScreen();
    // A panel hides the "+": Back returns to the list first.
    expect(screen.queryByTestId("newThread.add")).toBeNull();
  });
});

describe("project search (T3 NewTaskRouteScreen)", () => {
  const noli = { name: "noli-mobile", path: "/home/dev/src/noli-mobile" };
  it.each([
    ["", true],
    ["NOLI", true],
    ["src mobile", true],
    ["dotfiles", false],
    ["noli desktop", false],
  ] as const)("%j matches noli-mobile: %s", (query, expected) => {
    expect(matchesProjectSearch(noli, query)).toBe(expected);
  });
});
