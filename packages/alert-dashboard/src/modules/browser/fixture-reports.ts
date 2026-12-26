import {
  type FailureReportDetail,
  type FailureReportSummary,
  summarizeReport,
} from "@shepherdjerred/browser/report-contract";

import humanCheck from "./fixture-human-check.json" with { type: "json" };

const HUMAN_CHECK: FailureReportDetail = {
  report: {
    id: "rpt_1798228560000_0a1b2c3d",
    createdAt: "2026-12-22T19:56:00.000Z",
    host: "browser-cluster",
    scope: "temporal",
    profileName: "storm-promotion-reddit",
    agentId: null,
    sessionId: "ses_promo_02",
    tabId: "tab_promo_02",
    source: "caller",
    reason:
      "reddit-minecraftsmps: Reddit requires a browser security challenge",
    url: "https://www.reddit.com/r/MinecraftSMPs/submit/",
    title: "Reddit - Prove your humanity",
    steps: [
      {
        timestamp: "2026-12-22T19:55:31.000Z",
        step: "open https://www.reddit.com/r/MinecraftSMPs/submit/",
        ok: true,
        count: 1,
      },
      {
        timestamp: "2026-12-22T19:55:40.000Z",
        step: "read page",
        ok: true,
        count: 3,
      },
      {
        timestamp: "2026-12-22T19:55:58.000Z",
        step: 'click button "Post" (e12)',
        ok: false,
        count: 1,
      },
    ],
    browserErrors: [
      {
        timestamp: "2026-12-22T19:55:33.000Z",
        message:
          "Refused to load the script https://ads.example.com/tag.js because it violates the page's Content Security Policy",
      },
    ],
    failedRequests: [
      {
        timestamp: "2026-12-22T19:55:58.000Z",
        method: "POST",
        url: "https://www.reddit.com/svc/shreddit/graphql",
        status: 403,
        error: null,
      },
    ],
    screenshot: { status: "saved" },
  },
  screenshotBase64: humanCheck.jpegBase64,
};

const SIGNED_OUT: FailureReportDetail = {
  report: {
    ...HUMAN_CHECK.report,
    id: "rpt_1798221000000_4e5f6a7b",
    createdAt: "2026-12-22T17:50:00.000Z",
    profileName: "storm-promotion-minecraft-forum",
    source: "browser",
    reason: "click e4: Timeout 15000ms exceeded.",
    url: "https://www.minecraftforum.net/login",
    title: "Sign in",
    browserErrors: [],
    failedRequests: [],
    screenshot: {
      status: "withheld",
      reason: "The page showed a password or one-time-code field",
    },
  },
  screenshotBase64: null,
};

const DETAILS: readonly FailureReportDetail[] = [HUMAN_CHECK, SIGNED_OUT];

export const FIXTURE_REPORT_SUMMARIES: readonly FailureReportSummary[] =
  DETAILS.map(({ report }) => summarizeReport(report));

export function fixtureReportDetail(id: string): FailureReportDetail {
  const detail = DETAILS.find(({ report }) => report.id === id);
  if (detail === undefined) throw new Error(`No fixture report "${id}"`);
  return detail;
}
