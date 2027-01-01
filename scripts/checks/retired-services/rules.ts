/** The markers that identify each retired service, and what replaced it. */

export const RULE_IDS = [
  "linear",
  "posthog",
  "pagerduty",
  "sentry",
  "bugsink",
  "chartmuseum",
  "monarch",
] as const;

export type RetiredServiceId = (typeof RULE_IDS)[number];
export type RetiredServiceRule = Readonly<{
  id: RetiredServiceId;
  service: string;
  replacement: string;
  pattern: RegExp;
  gitGrepPatterns: readonly string[];
}>;

export const RETIRED_SERVICE_RULES: readonly RetiredServiceRule[] = [
  {
    id: "linear",
    service: "Linear",
    replacement:
      "Use first-party Tracker (packages/tracker, `toolkit tracker`) instead of retired Linear.",
    pattern: /\b(?:linear\.app|LINEAR_API_KEY|LINEAR_TEAM_ID)\b|@linear\/sdk/gi,
    gitGrepPatterns: [
      String.raw`linear\.app`,
      "LINEAR_API_KEY",
      "LINEAR_TEAM_ID",
      "@linear/sdk",
    ],
  },
  {
    id: "posthog",
    service: "PostHog",
    replacement:
      "Use first-party Analytics (packages/analytics, `@shepherdjerred/analytics-client`, t.sjer.red) instead of retired PostHog.",
    pattern: /\bposthog\b|j\.sjer\.red|\/static\/array\.js/gi,
    gitGrepPatterns: [
      "posthog",
      String.raw`j\.sjer\.red`,
      String.raw`/static/array\.js`,
    ],
  },
  {
    id: "pagerduty",
    service: "PagerDuty",
    replacement:
      "Use first-party Incidents (packages/incidents, `toolkit incident`) instead of retired PagerDuty.",
    pattern: /\bpagerduty\b|PAGERDUTY_/gi,
    gitGrepPatterns: ["pagerduty"],
  },
  {
    id: "sentry",
    service: "Sentry SaaS",
    replacement:
      "Use first-party Errors (packages/errors, logging.sjer.red, ERRORS_DSN) instead of retired Sentry SaaS.",
    pattern:
      /\b(?:sentry\.io|SENTRY_DSN|SENTRY_AUTH_TOKEN|SENTRY_ORG|SENTRY_PROJECT)\b/gi,
    gitGrepPatterns: [
      String.raw`sentry\.io`,
      "SENTRY_DSN",
      "SENTRY_AUTH_TOKEN",
      "SENTRY_ORG",
      "SENTRY_PROJECT",
    ],
  },
  {
    id: "bugsink",
    service: "Bugsink",
    replacement:
      "Use first-party Errors (packages/errors, logging.sjer.red, ERRORS_DSN) instead of retired Bugsink.",
    pattern:
      /bugsink\.sjer\.red|\bBUGSINK_(?:DSN|API_KEY|TOKEN|URL|HOST)\b|\bcollectOpsBugsink\b/gi,
    gitGrepPatterns: [
      String.raw`bugsink\.sjer\.red`,
      "BUGSINK_(DSN|API_KEY|TOKEN|URL|HOST)",
      "collectOpsBugsink",
    ],
  },
  {
    id: "chartmuseum",
    service: "ChartMuseum",
    replacement:
      "Use first-party Charts (packages/charts) or OCI registries instead of retired ChartMuseum.",
    pattern: /\bchartmuseum\b|CHARTMUSEUM_/gi,
    gitGrepPatterns: ["chartmuseum"],
  },
  {
    id: "monarch",
    service: "Monarch Money",
    replacement:
      "Use first-party Finance (packages/finance, `toolkit finance`) instead of retired Monarch Money.",
    // "Monarch" alone is also Monaco's tokenizer and an ordinary word.
    pattern:
      /\bmonarch[ -]?money\b|\bmonarch\.com\b|\bpackages\/monarch\b|\bmonarch-(?:exports?|worker|session)\b|MONARCH_|MonarchExport/gi,
    gitGrepPatterns: [
      "monarch[ -]?money",
      String.raw`monarch\.com`,
      "packages/monarch",
      "monarch-(exports?|worker|session)",
      "MONARCH_",
      "MonarchExport",
    ],
  },
];
