import type { StreakTracker } from "#activities/maintenance/ci-extended-verify/report.ts";

export type FakeStreakIssue = {
  identifier: string;
  number: number;
  title: string;
  description: string;
  labels: string[];
  open: boolean;
  comments: string[];
};

/**
 * An in-memory Tracker team. `loseNextResponse` makes the next write land and
 * then throw, as a lost HTTP response does, so a retry must find its own write.
 */
export function fakeStreakTracker(seed: FakeStreakIssue[] = []) {
  const issues = seed.map((issue) => structuredClone(issue));
  let nextNumber = 5000;
  let lose = false;
  const find = (identifier: string) => {
    const issue = issues.find((entry) => entry.identifier === identifier);
    if (issue === undefined) throw new Error(`No issue ${identifier}`);
    return issue;
  };
  const landed = () => {
    if (!lose) return;
    lose = false;
    throw new Error("Tracker response lost after the write");
  };
  const tracker: StreakTracker = {
    openStreakIssues: () =>
      Promise.resolve(
        issues
          .filter((issue) => issue.open)
          .map(({ identifier, number, description }) => ({
            identifier,
            number,
            description,
          })),
      ),
    commentBodies: (identifier) =>
      Promise.resolve([...find(identifier).comments]),
    createIssue: ({ title, description }) => {
      nextNumber++;
      const identifier = `AI-${nextNumber.toString()}`;
      issues.push({
        identifier,
        number: nextNumber,
        title,
        description,
        labels: ["nightly-extended-red", "Bug"],
        open: true,
        comments: [],
      });
      landed();
      return Promise.resolve(identifier);
    },
    comment: (identifier, body) => {
      find(identifier).comments.push(body);
      landed();
      return Promise.resolve();
    },
    complete: (identifier) => {
      find(identifier).open = false;
      landed();
      return Promise.resolve();
    },
  };
  return {
    issues,
    tracker,
    loseNextResponse() {
      lose = true;
    },
  };
}

/** AI-1730 as adopted: open, labelled, filed by hand with no report marker. */
export const ADOPTED_AI_1730: FakeStreakIssue = {
  identifier: "AI-1730",
  number: 1730,
  title:
    "CI: nightly extended tier is red on 25 of its last 32 runs, none green since 2026-12-07",
  description: "## Observed\nThe nightly extended run is red.",
  labels: ["nightly-extended-red", "Bug"],
  open: true,
  comments: [],
};
