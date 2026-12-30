import { z } from "zod";

const nonNegInt = () => z.number().int().nonnegative();

const FeedItemSchema = z.looseObject({
  kind: z.string(),
  id: z.string(),
  href: z.string(),
  occurredAt: z.string(),
  scheduleId: z.string().nullable(),
  eyebrow: z.string(),
  title: z.string(),
  subject: z.string(),
  headline: z.string(),
  mailboxFrom: z.string(),
  mailboxTo: z.string(),
  verdict: z.string(),
  deliveryStatus: z.string(),
  skipReason: z.string().optional(),
  prUrl: z.string().optional(),
  autoMergeEnabled: z.boolean().optional(),
  findingCount: nonNegInt(),
  actionableFindingCount: nonNegInt(),
  failedCheckCount: nonNegInt(),
});
type FeedItem = z.infer<typeof FeedItemSchema>;

const FeedResponseSchema = z.looseObject({
  items: z.array(FeedItemSchema),
});
type FeedResponse = z.infer<typeof FeedResponseSchema>;

const ScheduleLatestRunSchema = z.looseObject({
  id: z.string(),
  completedAt: z.string(),
  subject: z.string(),
  headline: z.string(),
  verdict: z.string(),
  deliveryStatus: z.string(),
  execution: z.string().optional(),
  skipReason: z.string().optional(),
  prUrl: z.string().optional(),
  autoMergeEnabled: z.boolean().optional(),
});

const ScheduleOverviewSchema = z.looseObject({
  scheduleId: z.string(),
  streamKind: z.string(),
  reportType: z.string(),
  title: z.string(),
  eyebrow: z.string(),
  cronLabel: z.string(),
  cadenceHours: z.number(),
  graceHours: z.number(),
  notificationPolicy: z.string(),
  automationMode: z.string(),
  freshness: z.string(),
  latestRun: ScheduleLatestRunSchema.nullable(),
});
type ScheduleOverview = z.infer<typeof ScheduleOverviewSchema>;

const ReportsKpisSchema = z.looseObject({
  needsReviewCount: nonNegInt(),
  autoPrCount7d: nonNegInt(),
  quietSkips7d: nonNegInt(),
  freshSchedules: nonNegInt(),
  totalSchedules: nonNegInt(),
  pendingIncidentEmails: nonNegInt(),
  failedIncidentEmails: nonNegInt(),
});

const OverviewResponseSchema = z.looseObject({
  kpis: ReportsKpisSchema,
  schedules: z.array(ScheduleOverviewSchema),
});
type OverviewResponse = z.infer<typeof OverviewResponseSchema>;

const ReportFindingSchema = z.looseObject({
  severity: z.string(),
  summary: z.string(),
  state: z.string().optional(),
  condition: z.string().optional(),
});

const ReportCheckSchema = z.looseObject({
  id: z.string(),
  label: z.string(),
  status: z.string(),
  summary: z.string(),
});

const ReportRemediationSchema = z.looseObject({
  outcome: z.string(),
  prUrl: z.string().optional(),
  branchName: z.string().optional(),
  autoMergeEnabled: z.boolean().optional(),
  summary: z.string().optional(),
});

const RunDetailSchema = z.looseObject({
  id: z.string(),
  subject: z.string(),
  eyebrow: z.string(),
  mailboxFrom: z.string(),
  mailboxTo: z.string(),
  deliveryStatus: z.string(),
  skipReason: z.string().optional(),
  messageId: z.string().nullable(),
  acceptedAt: z.string().nullable(),
  receivedAt: z.string(),
  plainBody: z.string(),
  report: z.looseObject({
    reportRunId: z.string(),
    reportType: z.string(),
    title: z.string(),
    headline: z.string(),
    verdict: z.string(),
    execution: z.string().optional(),
    scheduleId: z.string().optional(),
    findings: z.array(ReportFindingSchema).default([]),
    checks: z.array(ReportCheckSchema).default([]),
    remediation: ReportRemediationSchema.optional(),
  }),
  recentRuns: z
    .array(
      z.looseObject({
        id: z.string(),
        completedAt: z.string(),
        verdict: z.string(),
        deliveryStatus: z.string(),
      }),
    )
    .default([]),
});
type RunDetail = z.infer<typeof RunDetailSchema>;

const DigestSignalSchema = z.looseObject({
  title: z.string().optional(),
  summary: z.string().optional(),
  severity: z.string().optional(),
  id: z.string().optional(),
});

const DigestDetailSchema = z.looseObject({
  kind: z.string(),
  periodKey: z.string(),
  status: z.string(),
  skipReason: z.string().optional(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  subject: z.string(),
  mailboxFrom: z.string(),
  mailboxTo: z.string(),
  plainBody: z.string(),
  report: z.looseObject({
    kind: z.string(),
    periodKey: z.string(),
    periodStart: z.string(),
    periodEnd: z.string(),
    status: z.looseObject({
      severity: z.string(),
      summary: z.string(),
      stale: z.boolean(),
    }),
    attention: z.array(DigestSignalSchema).default([]),
    needsMe: z.array(DigestSignalSchema).default([]),
    newSinceLast: z.array(DigestSignalSchema).default([]),
    changes: z.array(z.looseObject({})).default([]),
    incidents: z
      .looseObject({
        opened: z.number().int().nonnegative(),
        resolved: z.number().int().nonnegative(),
        medianMinutesToResolve: z.number().nullable().optional(),
      })
      .optional(),
  }),
});
type DigestDetail = z.infer<typeof DigestDetailSchema>;

function compactText(text: string, maxLen: number): string {
  const normalized = text.replaceAll(/\s+/gu, " ").trim();
  return normalized.length <= maxLen
    ? normalized
    : `${normalized.slice(0, maxLen - 1)}…`;
}

function formatFeedItem(item: FeedItem): string {
  const sched = item.scheduleId === null ? "" : ` schedule=${item.scheduleId}`;
  const pr = item.prUrl === undefined ? "" : ` pr=${item.prUrl}`;
  const counts = `findings=${String(item.findingCount)} actionable=${String(item.actionableFindingCount)} failedChecks=${String(item.failedCheckCount)}`;
  return `${item.id} [${item.kind}] verdict=${item.verdict} delivery=${item.deliveryStatus}${sched} at=${item.occurredAt} ${counts}${pr} — ${compactText(item.headline, 100)}`;
}

function formatFeed(response: FeedResponse): string[] {
  if (response.items.length === 0) return ["No reports matched."];
  return response.items.map(formatFeedItem);
}

function formatScheduleLine(schedule: ScheduleOverview): string {
  const latest =
    schedule.latestRun === null
      ? "latest=none"
      : `latest=${schedule.latestRun.verdict}/${schedule.latestRun.deliveryStatus}@${schedule.latestRun.completedAt}`;
  return `${schedule.scheduleId} [${schedule.freshness}] ${schedule.streamKind} mode=${schedule.automationMode} cron="${schedule.cronLabel}" ${latest}`;
}

function formatOverview(overview: OverviewResponse): string[] {
  const { kpis, schedules } = overview;
  const lines = [
    `Reports Schedules: fresh=${String(kpis.freshSchedules)}/${String(kpis.totalSchedules)}  needsReview=${String(kpis.needsReviewCount)}  autoPr7d=${String(kpis.autoPrCount7d)}  quietSkips7d=${String(kpis.quietSkips7d)}`,
    `Incident Mail: pending=${String(kpis.pendingIncidentEmails)}  failed=${String(kpis.failedIncidentEmails)}`,
  ];
  if (schedules.length === 0) {
    lines.push("No schedules matched.");
    return lines;
  }
  for (const schedule of schedules) {
    lines.push(`  ${formatScheduleLine(schedule)}`);
  }
  return lines;
}

function formatRunDetail(detail: RunDetail, includeBody: boolean): string[] {
  const { report } = detail;
  const exec =
    report.execution === undefined ? "" : `  Execution: ${report.execution}`;
  const sched =
    report.scheduleId === undefined ? "" : `  Schedule: ${report.scheduleId}`;
  const skip =
    detail.skipReason === undefined ? "" : `  Skip: ${detail.skipReason}`;
  const lines = [
    `Report ${detail.id} [${report.verdict}] ${report.title} (${report.reportType})`,
    `Subject: ${detail.subject}`,
    `Headline: ${report.headline}`,
    `Delivery: ${detail.deliveryStatus}${skip}${exec}${sched}`,
    `Mailbox: ${detail.mailboxFrom} -> ${detail.mailboxTo}  Received: ${detail.receivedAt}`,
  ];
  if (report.remediation !== undefined) {
    const pr =
      report.remediation.prUrl === undefined
        ? ""
        : ` pr=${report.remediation.prUrl}`;
    const branch =
      report.remediation.branchName === undefined
        ? ""
        : ` branch=${report.remediation.branchName}`;
    lines.push(`Remediation: ${report.remediation.outcome}${pr}${branch}`);
  }
  const failedChecks = report.checks.filter(
    (check) => check.status === "failed",
  );
  lines.push(
    `Checks: ${String(report.checks.length)} total (${String(failedChecks.length)} failed)  Findings: ${String(report.findings.length)}  Recent runs: ${String(detail.recentRuns.length)}`,
  );
  for (const check of failedChecks.slice(0, 10)) {
    lines.push(
      `  [check:failed] ${check.label} — ${compactText(check.summary, 120)}`,
    );
  }
  for (const finding of report.findings.slice(0, 20)) {
    const state = finding.state === undefined ? "" : `/${finding.state}`;
    lines.push(
      `  [${finding.severity}${state}] ${compactText(finding.summary, 120)}`,
    );
  }
  if (report.findings.length > 20) {
    lines.push(
      `  ... and ${String(report.findings.length - 20)} more findings`,
    );
  }
  if (includeBody) {
    lines.push("", "--- Plain Body ---", detail.plainBody);
  }
  return lines;
}

type DigestSignal = z.infer<typeof DigestSignalSchema>;

function formatSignalLines(
  label: string,
  items: readonly DigestSignal[],
): string[] {
  return items.slice(0, 10).map((item) => {
    const text = item.title ?? item.summary ?? item.id ?? "(unnamed)";
    const sev = item.severity === undefined ? "" : `[${item.severity}] `;
    return `  ${label}: ${sev}${compactText(text, 120)}`;
  });
}

function formatDigestDetail(
  detail: DigestDetail,
  includeBody: boolean,
): string[] {
  const { report } = detail;
  const skip =
    detail.skipReason === undefined ? "" : `  Skip: ${detail.skipReason}`;
  const sent = detail.sentAt ?? "unsent";
  const stale = report.status.stale ? " (stale)" : "";
  const lines = [
    `Digest ${detail.kind}/${detail.periodKey} [${detail.status}] severity=${report.status.severity}${stale}`,
    `Subject: ${detail.subject}`,
    `Period: ${report.periodStart} -> ${report.periodEnd}  Sent: ${sent}${skip}`,
    `Summary: ${report.status.summary}`,
    `Signals: attention=${String(report.attention.length)}  needsMe=${String(report.needsMe.length)}  newSinceLast=${String(report.newSinceLast.length)}  changes=${String(report.changes.length)}`,
  ];
  if (report.incidents !== undefined) {
    const mttr =
      report.incidents.medianMinutesToResolve == null
        ? "n/a"
        : `${String(report.incidents.medianMinutesToResolve)}m`;
    lines.push(
      `Incidents: opened=${String(report.incidents.opened)}  resolved=${String(report.incidents.resolved)}  medianResolve=${mttr}`,
    );
  }
  lines.push(
    ...formatSignalLines("needsMe", report.needsMe),
    ...formatSignalLines("attention", report.attention),
  );
  if (includeBody) {
    lines.push("", "--- Plain Body ---", detail.plainBody);
  }
  return lines;
}

export const reportViews = {
  feed: { schema: FeedResponseSchema, format: formatFeed },
  overview: { schema: OverviewResponseSchema, format: formatOverview },
  run: { schema: RunDetailSchema, format: formatRunDetail },
  digest: { schema: DigestDetailSchema, format: formatDigestDetail },
};
