import { describe, expect, test } from "vitest";
import {
  nextReportLine,
  repeatsTitle,
  runNote,
  runTrouble,
  whenLabel,
} from "#src/lib/reports/report-words.ts";

// A Friday.
const NOW = Date.parse("2027-01-01T12:00:00.000Z");

function schedule(cronExpression: string, isEnabled = true) {
  return { cronExpression, scheduleTimezone: "UTC", isEnabled };
}

const line = (...reports: ReturnType<typeof schedule>[]) =>
  nextReportLine(reports, NOW, "UTC");

describe("nextReportLine", () => {
  test("says the day of the soonest schedule", () => {
    expect(line(schedule("0 18 * * *"))).toBe("The next one is today.");
    expect(line(schedule("0 0 * * 0"), schedule("0 9 * * *"))).toBe(
      "The next one is tomorrow.",
    );
    expect(line(schedule("0 0 * * 0"))).toBe("The next one is on Sunday.");
    expect(line(schedule("0 0 1 * *"))).toBe("The next one is on February 1.");
  });

  test("leaves out reports that are off", () => {
    expect(line(schedule("0 9 * * *", false), schedule("0 0 * * 0"))).toBe(
      "The next one is on Sunday.",
    );
    expect(line(schedule("0 9 * * *", false))).toBeUndefined();
  });
});

const RUN = {
  status: "SUCCESS",
  deliveryState: "DELIVERED",
  deliveryError: null,
  errorMessage: null,
  rowsReturned: 3,
};

describe("runTrouble", () => {
  test("says nothing when a run worked and was posted", () => {
    expect(runTrouble(RUN, "#match-reports")).toBeUndefined();
    expect(runNote(RUN)).toBe("3 results");
  });

  test("says a failure in one line, without a result count", () => {
    const failed = { ...RUN, status: "FAILED", errorMessage: "Too slow." };
    expect(runTrouble(failed, "#match-reports")).toBe("Failed. Too slow.");
    expect(runNote(failed)).toBe("Failed");
    const unposted = { ...RUN, deliveryState: "FAILED" };
    expect(runTrouble(unposted, "#match-reports")).toBe(
      "Didn't post to #match-reports.",
    );
    expect(runNote(unposted)).toBe("Didn't post");
  });
});

test("a description that only repeats the title is spotted", () => {
  expect(repeatsTitle("Weekly server recap.", "Weekly Server Recap")).toBe(
    true,
  );
  expect(repeatsTitle("Weekly games", "Weekly Server Recap")).toBe(false);
});

describe("whenLabel", () => {
  test("names the report's zone only when the viewer is elsewhere", () => {
    expect(whenLabel("Europe/London", "Europe/London")).toBe("When");
    expect(whenLabel("America/Los_Angeles", "Europe/London")).toBe(
      "When (Pacific time)",
    );
  });
});
