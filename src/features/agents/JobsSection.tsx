import type { BackgroundJob } from "@melonsmasher/noli-contracts";

import { StatusGlyph } from "../../brand";
import { Button } from "../../ui/Button";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { jobLabel, type JobRow } from "./jobs";
import { useThreadJobs } from "./useJobCancels";

/** The Session sheet's background jobs for one thread, from the live `Work` snapshot. */
export function JobsSection({
  machineId,
  threadId,
  enabled,
}: {
  readonly machineId: string;
  readonly threadId: string;
  readonly enabled: boolean;
}) {
  const jobs = useThreadJobs(machineId, threadId, { enabled });
  return (
    <JobsList
      rows={jobs.rows}
      live={jobs.live}
      reason={jobs.reason}
      onCancel={(job) => void jobs.cancel(job)}
    />
  );
}

export interface JobsListProps {
  readonly rows: readonly JobRow[];
  /** The list is current; otherwise only this phone's own cancel outcomes are shown. */
  readonly live: boolean;
  readonly reason: string | null;
  readonly onCancel: (job: BackgroundJob) => void;
}

export function JobsList({ rows, live, reason, onCancel }: JobsListProps) {
  return (
    <ListSection
      title="Background jobs"
      footer={
        !live
          ? (reason ?? "Waiting for the session's live state.")
          : rows.length === 0
            ? "No background jobs are running."
            : (reason ??
              "Cancel stops only that job. It counts as cancelled once the session stops listing it.")
      }
      testID="session.jobs"
    >
      {rows.map((row) => (
        <ListRow
          key={row.id}
          leading={<StatusGlyph kind={row.kind} label={row.text} />}
          label={row.text}
          {...(row.cancel && "message" in row.cancel ? { description: row.cancel.message } : {})}
          accessory={
            row.job && row.cancellable ? (
              <Button
                label="Cancel"
                tone="neutral"
                accessibilityLabel={`Cancel ${jobLabel(row.job)}`}
                disabled={reason !== null}
                onPress={() => onCancel(row.job!)}
                testID={`session.jobs.cancel.${row.id}`}
              />
            ) : undefined
          }
          testID={`session.jobs.${row.id}`}
        />
      ))}
    </ListSection>
  );
}
