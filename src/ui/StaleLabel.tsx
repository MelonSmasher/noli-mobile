import { useEffect, useState } from "react";

import { AppText } from "./AppText";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const DATE = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });

/**
 * "Last updated …" for cached data (English only, no i18n framework in v1).
 * A future timestamp (clock skew) reads as "just now", never as negative.
 */
export function formatLastUpdated(at: number, now: number): string {
  const age = Math.max(0, now - at);
  if (age < MINUTE) return "Last updated just now";
  if (age < HOUR) return `Last updated ${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY) return `Last updated ${Math.floor(age / HOUR)} h ago`;
  return `Last updated ${DATE.format(at)}`;
}

export interface StaleLabelProps {
  /** Epoch milliseconds of the last successful read. */
  readonly at: number;
  readonly testID?: string;
}

/** Labels cached data with its age; re-renders each minute while mounted. */
export function StaleLabel({ at, testID }: StaleLabelProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE);
    return () => clearInterval(timer);
  }, []);
  return (
    <AppText variant="caption" tone="muted" testID={testID}>
      {formatLastUpdated(at, now)}
    </AppText>
  );
}
