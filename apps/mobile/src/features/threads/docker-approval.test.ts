import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import { approvalLabel, dockerApprovalAnswers } from "./docker-approval";

const all = { decline: true, allowOnce: true, allowProject: true, allowThread: true };
const every = ["allowOnce", "allowProject", "allowThread", "decline"] as const;

describe("dockerApprovalAnswers", () => {
  it("offers what the approval takes, in the desktop's order", () => {
    const answers = dockerApprovalAnswers({ answers: every, source: "proxy" }, all);
    expect(answers.map(({ choice }) => choice)).toEqual([
      "decline",
      "allowProject",
      "allowOnce",
      "allowThread",
    ]);
    expect(answers.map(({ label }) => m(label))).toEqual([
      "Decline",
      "Always for this project",
      "Allow once",
      "Allow for this thread",
    ]);
  });

  it("offers only what the session may give: a chat-only phone gets none", () => {
    // allowProject also needs access write.
    const noAccessWrite = { ...all, allowProject: false };
    expect(
      dockerApprovalAnswers({ answers: every, source: "proxy" }, noAccessWrite).map(
        ({ choice }) => choice,
      ),
    ).toEqual(["decline", "allowOnce", "allowThread"]);
    const none = { decline: false, allowOnce: false, allowProject: false, allowThread: false };
    expect(dockerApprovalAnswers({ answers: every, source: "proxy" }, none)).toEqual([]);
  });

  it("names Docker in the project-wide answer when Codex asks", () => {
    const [project] = dockerApprovalAnswers({ answers: ["allowProject"], source: "codex" }, all);
    expect(m(project!.label)).toBe("Always for Docker in this project");
  });
});

describe("approvalLabel", () => {
  it("names each kind of approval as the desktop does, never by its raw request kind", () => {
    const kinds = [
      "command",
      "file-change",
      "file-read",
      "permission",
      "mcp-elicitation",
      "docker",
    ] as const;
    expect(kinds.map((kind) => m(approvalLabel(kind)))).toEqual([
      "Command approval",
      "File change approval",
      "File read approval",
      "App permission approval",
      "App access approval",
      "Docker approval",
    ]);
  });

  it("names a kind it does not know as an approval rather than by its raw value", () => {
    expect(m(approvalLabel("browser-control" as never))).toBe("Approval");
    expect(m(approvalLabel("constructor" as never))).toBe("Approval");
    expect(m(approvalLabel("toString" as never))).toBe("Approval");
  });
});
