import type { Reporter } from "vitest/node";

/**
 * Ends a run at a deadline and keeps its results. Killing Vitest writes no
 * JUnit report at all; cancelling marks the running test and the rest as
 * skipped and still writes the report. The exit code says the run was cut
 * short, because Vitest alone would report success.
 */
export function runDeadline(minutes: number): Reporter {
  let timer: NodeJS.Timeout | undefined;
  let expired = false;
  return {
    onInit(vitest) {
      timer = setTimeout(() => {
        expired = true;
        console.error(
          `Stopping at the ${minutes.toString()}-minute deadline; the remaining tests are skipped`,
        );
        void vitest.cancelCurrentRun("keyboard-input");
      }, minutes * 60_000);
      timer.unref();
    },
    onTestRunEnd() {
      clearTimeout(timer);
      if (expired) process.exitCode = 124;
    },
  };
}
