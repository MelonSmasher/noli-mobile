import { useEffect, useState } from "react";

/** The wall clock, re-read every `everyMs` while `active` (relative times, "last seen"). */
export function useNow(everyMs = 60_000, active = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, active]);
  return now;
}
