import { useEffect, useState } from "react";

/**
 * Tracks a wall-clock timestamp that refreshes whenever the tab becomes
 * visible, so time-of-day greetings and relative date dividers stay current.
 */
export function useVisibleClockMs(): number {
  const [clockMs, setClockMs] = useState(() => Date.now());

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") setClockMs(Date.now());
    };
    document.addEventListener("visibilitychange", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  return clockMs;
}
