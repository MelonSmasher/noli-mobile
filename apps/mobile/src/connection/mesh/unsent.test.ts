import { EnvironmentId, ProjectId, ProviderInstanceId } from "@noli/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { DraftComposerImageAttachment } from "../../lib/composerImages";
import { countUnsent, unsentSummary } from "./unsent";

const studio = EnvironmentId.make("environment-studio");
const laptop = EnvironmentId.make("environment-laptop");

const text = (value: string) => ({ text: value, attachments: [] });
const image: DraftComposerImageAttachment = {
  type: "image",
  id: "photo",
  name: "photo.png",
  mimeType: "image/png",
  sizeBytes: 5,
  previewUri: "file:///photo.png",
  fileUri: "file:///photo.png",
};

describe("unsent counts", () => {
  const sources = {
    queued: [{ environmentId: studio }, { environmentId: studio }, { environmentId: laptop }],
    drafts: {
      [`${studio}:thread-1`]: text("half a reply"),
      [`${studio}:thread-2`]: text(""),
      [`${studio}:thread-5`]: text("  \n"),
      // Only whitespace, but a photo: something to send.
      [`${studio}:thread-6`]: { text: " ", attachments: [image] },
      // Only a model and mode choice: no message to lose.
      [`${studio}:thread-4`]: {
        ...text(""),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access" as const,
      },
      [`${laptop}:thread-3`]: text("for the laptop"),
      "new-task:abc": {
        ...text("a new task"),
        project: { environmentId: studio, projectId: ProjectId.make("p"), createdAt: "" },
      },
      // A queued new task's editor draft: its outbox message already counts for it.
      "pending-task:message-1": {
        ...text("queued task"),
        project: { environmentId: studio, projectId: ProjectId.make("p"), createdAt: "" },
      },
    },
    triage: [{ environmentId: studio }, { environmentId: laptop }],
    // Comments drafted on two of the studio's issues and one of the laptop's.
    issueComments: (environmentId: EnvironmentId) =>
      environmentId === studio ? 2 : environmentId === laptop ? 1 : 0,
    // A pull-request review started on the laptop.
    reviewDrafts: (environmentId: EnvironmentId) => (environmentId === laptop ? 1 : 0),
  };

  it("counts drafts with something in them, issue comments, reviews, queued messages and offline triage, per environment", () => {
    expect(countUnsent(sources, [studio])).toEqual({ drafts: 5, outbox: 3 });
    expect(countUnsent(sources, [laptop])).toEqual({ drafts: 3, outbox: 2 });
    expect(countUnsent(sources, [studio, laptop])).toEqual({ drafts: 8, outbox: 5 });
    // An environment named twice is counted once.
    expect(countUnsent(sources, [studio, studio])).toEqual({ drafts: 5, outbox: 3 });
    expect(countUnsent(sources, [laptop, laptop])).toEqual({ drafts: 3, outbox: 2 });
  });

  it("counts nothing for no environment, or one with nothing unsent", () => {
    expect(countUnsent(sources, [])).toEqual({ drafts: 0, outbox: 0 });
    expect(countUnsent(sources, [EnvironmentId.make("environment-other")])).toEqual({
      drafts: 0,
      outbox: 0,
    });
  });

  it("does not take an environment whose id starts another's for that one", () => {
    const prefixed = EnvironmentId.make(`${studio}-2`);
    expect(
      countUnsent(
        {
          queued: [],
          drafts: { [`${prefixed}:t`]: text("x") },
          triage: [],
          issueComments: () => 0,
          reviewDrafts: () => 0,
        },
        [studio],
      ),
    ).toEqual({ drafts: 0, outbox: 0 });
  });

  it("says what goes, and says so when it could not count", () => {
    expect(unsentSummary({ drafts: 2, outbox: 1 })).toBe(
      "This deletes 2 unsent drafts and 1 outbox item.",
    );
    expect(unsentSummary({ drafts: 1, outbox: 0 })).toBe("This deletes 1 unsent draft.");
    expect(unsentSummary({ drafts: 0, outbox: 3 })).toBe("This deletes 3 outbox items.");
    expect(unsentSummary({ drafts: 0, outbox: 0 })).toBe(
      "No unsent drafts or outbox items are deleted.",
    );
    expect(unsentSummary(null)).toMatch(/could not be counted/);
  });
});
