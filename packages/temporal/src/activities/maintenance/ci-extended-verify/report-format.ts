import type {
  ExtendedVerifyCommitRange,
  ExtendedVerifyNightRef,
  ExtendedVerifyNightReport,
  ExtendedVerifyVerdict,
  ExtendedVerifyWorkflowFinding,
} from "#shared/ci-extended-verify.ts";

/** The one label that keys a red streak's issue in Tracker team `AI`. */
export const NIGHTLY_RED_LABEL = "nightly-extended-red";

const MARKER =
  /<!-- ci-extended-verify:pipeline:(\d+) verdict:(green|red|starved) -->/gu;

/** Every issue body and comment carries one; a retry finds it and writes nothing. */
export function nightMarker(
  pipeline: number,
  verdict: ExtendedVerifyVerdict,
): string {
  return `<!-- ci-extended-verify:pipeline:${pipeline.toString()} verdict:${verdict} -->`;
}

/** The nights already reported in an issue's body and comments. */
export function reportedNights(
  texts: readonly string[],
): Map<number, ExtendedVerifyVerdict> {
  const nights = new Map<number, ExtendedVerifyVerdict>();
  for (const text of texts)
    for (const match of text.matchAll(MARKER)) {
      const verdict = match[2];
      if (verdict === "green" || verdict === "red" || verdict === "starved")
        nights.set(Number(match[1]), verdict);
    }
  return nights;
}

const short = (sha: string) => sha.slice(0, 12);
const plural = (count: number, noun: string) =>
  `${count.toString()} ${noun}${count === 1 ? "" : "s"}`;
const pipelineLink = (night: ExtendedVerifyNightRef) =>
  `pipeline [${night.pipeline.toString()}](${night.url})`;

function nightLine(night: ExtendedVerifyNightRef): string {
  return `${pipelineLink(night)} on ${night.night} at \`${short(night.source)}\``;
}

function findingLines(finding: ExtendedVerifyWorkflowFinding): string[] {
  return [
    `- **${finding.name}** (${finding.state}): ${finding.detail}`,
    ...finding.failedTasks.map((task) => `  - \`${task}\``),
    ...(finding.lastLines === undefined || finding.lastLines.length === 0
      ? []
      : [
          "",
          "  Last output:",
          "",
          "  ```text",
          // A fence inside the log would end this block early.
          ...finding.lastLines.map(
            (line) => `  ${line.replaceAll("```", "~~~")}`,
          ),
          "  ```",
          "",
        ]),
  ];
}

function failureSection(report: ExtendedVerifyNightReport): string[] {
  const { findings } = report.evidence;
  const failedTasks = findings.reduce(
    (count, finding) => count + finding.failedTasks.length,
    0,
  );
  const lines =
    report.verdict === "starved"
      ? [
          report.deadline === null
            ? "**Starved:** no required workflow produced a test verdict; each was killed before turbo printed a summary. This is CI capacity, not a test failure."
            : `**Starved:** the pipeline was still \`${report.deadline.status}\` ${report.deadline.hours.toString()} hours after submission, so the Workflow stopped waiting. This is CI capacity, not a test failure.`,
          "",
        ]
      : [`${plural(failedTasks, "failed task")}:`, ""];
  return [
    ...lines,
    ...(findings.length === 0
      ? ["- no workflow reported a failure"]
      : findings.flatMap((finding) => findingLines(finding))),
  ];
}

function rangeLines(
  range: ExtendedVerifyCommitRange,
  listCommits: boolean,
): string[] {
  const summary = `${plural(range.total, "commit")} ([compare](${range.compareUrl}))`;
  if (!listCommits || range.commits.length === 0) return [summary];
  const remaining = range.total - range.commits.length;
  return [
    `${summary}, newest first:`,
    "",
    ...range.commits.map(
      (commit) => `- \`${short(commit.sha)}\` ${commit.subject}`,
    ),
    ...(remaining > 0 ? [`- and ${plural(remaining, "older commit")}`] : []),
  ];
}

function lastGreenSection(
  report: ExtendedVerifyNightReport,
  listCommits: boolean,
): string[] {
  const { lastGreen, sinceLastGreen } = report.evidence;
  if (lastGreen === null || sinceLastGreen === null)
    return [
      "No green night was found in the recent nightly history, so there is no commit range to suspect.",
    ];
  return [
    `Last green night: ${nightLine(lastGreen)}.`,
    "",
    ...rangeLines(sinceLastGreen, listCommits),
  ];
}

const VERDICT_NOUN = { red: "red", starved: "starved", green: "green" };

/** The streak so far, from every night this issue has recorded. */
export function streakTally(
  nights: ReadonlyMap<number, ExtendedVerifyVerdict>,
): string {
  const counts = { red: 0, starved: 0 };
  for (const verdict of nights.values())
    if (verdict !== "green") counts[verdict]++;
  return `${plural(counts.red + counts.starved, "night")} recorded on this issue: ${counts.red.toString()} red, ${counts.starved.toString()} starved`;
}

export function streakIssueTitle(report: ExtendedVerifyNightReport): string {
  return `Nightly extended CI is red since ${report.evidence.night.night}`;
}

export function streakIssueBody(report: ExtendedVerifyNightReport): string {
  const { night } = report.evidence;
  return [
    `The nightly extended verify run ended ${VERDICT_NOUN[report.verdict]} at ${nightLine(night)}.`,
    "",
    "## Failed tasks",
    "",
    ...failureSection(report),
    "",
    "## Since the last green night",
    "",
    ...lastGreenSection(report, true),
    "",
    "## This issue",
    "",
    `It is the one open \`${NIGHTLY_RED_LABEL}\` issue. \`runCiExtendedVerifyWorkflow\` comments on each further red night and closes it on the first green night. Reproduce a task with \`bun run verify:extended -- --filter=<package>\`. A \`<package>#coverage-ratchet\` task means that package fell below its figure in \`.coverage-baseline.json\`; measure it again with \`bun run verify:coverage -- --filter=<package>\`, or accept the drop with the command in the \`verify-coverage-nightly\` log.`,
    "",
    nightMarker(night.pipeline, report.verdict),
  ].join("\n");
}

/**
 * A further red night. The first automated report on an adopted issue lists
 * the commits since the last green night, which its body does not carry.
 */
export function streakCommentBody(
  report: ExtendedVerifyNightReport,
  options: {
    nights: ReadonlyMap<number, ExtendedVerifyVerdict>;
    others: readonly string[];
  },
): string {
  const { night, previousNight, sincePreviousNight } = report.evidence;
  const firstReport = options.nights.size === 0;
  const nights = new Map(options.nights).set(night.pipeline, report.verdict);
  const previous =
    firstReport || previousNight === null || sincePreviousNight === null
      ? []
      : [
          "### Since the previous night",
          "",
          `Previous night: ${nightLine(previousNight)} (${previousNight.status}).`,
          "",
          ...rangeLines(sincePreviousNight, true),
          "",
        ];
  return [
    `${report.verdict === "starved" ? "Starved" : "Red"} again: ${nightLine(night)}.`,
    "",
    "### Failed tasks",
    "",
    ...failureSection(report),
    "",
    ...previous,
    "### Since the last green night",
    "",
    ...lastGreenSection(report, firstReport),
    "",
    `Streak: ${streakTally(nights)}.`,
    ...(options.others.length === 0
      ? []
      : [
          "",
          `Other open \`${NIGHTLY_RED_LABEL}\` issues: ${options.others.join(", ")}.`,
        ]),
    "",
    nightMarker(night.pipeline, report.verdict),
  ].join("\n");
}

export function streakClosingBody(
  report: ExtendedVerifyNightReport,
  nights: ReadonlyMap<number, ExtendedVerifyVerdict>,
): string {
  const { night } = report.evidence;
  return [
    `Green at ${nightLine(night)}; closing this streak (${streakTally(nights)}).`,
    "",
    nightMarker(night.pipeline, "green"),
  ].join("\n");
}
