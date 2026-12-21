import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import type { DockerApprovalDetail } from "@noli/contracts";

import {
  approvalLabel,
  cutAsFact,
  cutWhole,
  dockerApprovalAnswers,
  dockerApprovalQuestion,
  dockerFactLabel,
  dockerWhyAsked,
} from "./docker-approval";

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

const proxy = (detail: Partial<DockerApprovalDetail>): DockerApprovalDetail => ({
  operation: "create container web",
  resource: "web",
  breaks: [],
  source: "proxy",
  answers: every,
  ...detail,
});

const symlinkedFolder = {
  rule: "bindMounts",
  value: "/work/data",
  resolved: "/srv/shared/data",
} as const;

describe("dockerApprovalQuestion", () => {
  it("asks to mount one folder, with where it resolves: the folder Always allows", () => {
    const question = dockerApprovalQuestion(proxy({ asks: [symlinkedFolder] }));
    expect(question).toEqual({ kind: "policy", asks: [symlinkedFolder], mount: symlinkedFolder });
  });

  it("asks to allow the request when it asks for more than one folder, or more than folders", () => {
    const other = { rule: "bindMounts", value: "/work/cache" } as const;
    expect(dockerApprovalQuestion(proxy({ asks: [symlinkedFolder, other] }))).toEqual({
      kind: "policy",
      asks: [symlinkedFolder, other],
      mount: null,
    });
    const capabilities = { rule: "capabilities", value: "SYS_ADMIN" } as const;
    expect(dockerApprovalQuestion(proxy({ asks: [symlinkedFolder, capabilities] }))).toEqual({
      kind: "policy",
      asks: [symlinkedFolder, capabilities],
      mount: null,
    });
  });

  it("lists the stacks an access answer shares, and says nothing else is only when none is", () => {
    const stack = { rule: "stack", value: "shop", members: ["shop-db", "shop-web"] } as const;
    expect(dockerApprovalQuestion(proxy({ rule: "access", asks: [stack] }))).toEqual({
      kind: "access",
      stacks: [stack],
      sharesNothingElse: false,
    });
    expect(dockerApprovalQuestion(proxy({ rule: "access", asks: [] }))).toEqual({
      kind: "access",
      stacks: [],
      sharesNothingElse: true,
    });
  });

  it("keeps the server's sentence for a server that says nothing of what was asked", () => {
    expect(dockerApprovalQuestion(proxy({}))).toEqual({ kind: "sentence" });
    // An access question without asks cannot say which stacks it shares, so it says nothing else.
    expect(dockerApprovalQuestion(proxy({ rule: "access" }))).toEqual({ kind: "sentence" });
    expect(dockerApprovalQuestion(proxy({ asks: [] }))).toEqual({ kind: "sentence" });
    expect(dockerApprovalQuestion(proxy({ source: "codex", asks: [symlinkedFolder] }))).toEqual({
      kind: "codex",
    });
  });

  it("names each fact and why it was asked as the desktop does", () => {
    expect(m(dockerFactLabel("bindMounts"))).toBe("folder");
    expect(m(dockerFactLabel("publishedPorts"))).toBe("ports on");
    expect(m(dockerWhyAsked("bindMounts", "catalog"))).toBe(
      "It is outside catalog and its worktrees, and folders outside the project are set to Ask.",
    );
    expect(m(dockerWhyAsked("bindMounts", null))).toBe(
      "It is outside the project and its worktrees, and folders outside the project are set to Ask.",
    );
    expect(m(dockerWhyAsked("gpus", "catalog"))).toBe("GPUs are set to Ask.");
  });
});

describe("cutAsFact", () => {
  it("offers a value whole when the card cuts it, by length or by its hidden characters", () => {
    expect(cutAsFact("/srv/shared/data")).toBe(false);
    expect(cutAsFact("a".repeat(600))).toBe(false);
    expect(cutAsFact("a".repeat(601))).toBe(true);
    // Each run of hidden characters is one named part; past the head's 60 and the tail's 12, the
    // middle is cut however short the text.
    expect(cutAsFact("a\u200B".repeat(50))).toBe(false);
    expect(cutAsFact("a\u200B".repeat(100))).toBe(true);
  });
});

describe("cutWhole", () => {
  it("is a value cut even shown whole, which is copied whole instead", () => {
    expect(cutWhole("a".repeat(601))).toBe(false);
    expect(cutWhole("a".repeat(100_000))).toBe(false);
    expect(cutWhole("a".repeat(100_001))).toBe(true);
    expect(cutWhole("a\u200B".repeat(3000))).toBe(true);
  });
});

describe("dockerApprovalAnswers' lasting answer", () => {
  const lasting = (detail: DockerApprovalDetail, project: string | null) =>
    m(
      dockerApprovalAnswers(detail, all, project).find(({ choice }) => choice === "allowProject")!
        .label,
    );

  it("names what Always allows, and in which project", () => {
    expect(lasting(proxy({ asks: [symlinkedFolder] }), "catalog")).toBe(
      "Always allow this folder in catalog",
    );
    expect(lasting(proxy({ asks: [symlinkedFolder, symlinkedFolder] }), "catalog")).toBe(
      "Always allow these folders in catalog",
    );
    expect(
      lasting(
        proxy({ asks: [symlinkedFolder, { rule: "privileged", value: "privileged" }] }),
        "catalog",
      ),
    ).toBe("Always allow these in catalog");
    expect(lasting(proxy({ asks: [{ rule: "gpus", value: "all" }] }), "catalog")).toBe(
      "Always allow GPUs in catalog",
    );
  });

  it("falls back to the plain answer when it cannot name the project or what was asked", () => {
    expect(lasting(proxy({ asks: [symlinkedFolder] }), null)).toBe("Always for this project");
    expect(lasting(proxy({}), "catalog")).toBe("Always for this project");
    // Stacks are shared by an access answer, not allowed by Always.
    expect(
      lasting(proxy({ asks: [{ rule: "stack", value: "shop", members: [] }] }), "catalog"),
    ).toBe("Always for this project");
    expect(lasting(proxy({ source: "codex", asks: [symlinkedFolder] }), "catalog")).toBe(
      "Always for Docker in this project",
    );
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
