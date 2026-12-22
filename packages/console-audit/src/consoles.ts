/**
 * Each console the audit opens: the server it runs on and its list and
 * detail pages, with the text each page shows once its fixture data is in.
 */
import type { Upstream } from "./servers.ts";
import type { ConsoleId, ConsoleViews } from "./views.ts";

export type ConsoleSpec = {
  readonly id: ConsoleId;
  readonly name: string;
  readonly server: string;
  readonly views: (upstream: Upstream) => ConsoleViews;
};

function seededValue(upstream: Upstream, key: string): string {
  const value = upstream.seeded?.[key];
  if (value === undefined) throw new Error(`nothing seeded for ${key}`);
  return value;
}

/** Each console, the server it runs on, and its list and detail pages. */
export const CONSOLES: readonly ConsoleSpec[] = [
  {
    id: "hub",
    name: "Hub",
    server: "hub",
    views: () => ({
      list: { path: "/alerts", ready: "DiskFull" },
      detail: {
        path: `/alerts/alert_${"a".repeat(32)}`,
        ready: "Storage volume is nearly full",
      },
    }),
  },
  {
    id: "incidents",
    name: "Incidents",
    server: "hub",
    views: () => ({
      list: { path: "/incidents", ready: "INC-4" },
      detail: {
        path: "/incidents/INC-3",
        ready: "main is red: pipeline #19256 failed verify",
      },
    }),
  },
  {
    id: "security",
    name: "Security",
    server: "hub",
    views: () => ({
      list: { path: "/security/monorepo/findings", ready: "SEC-1" },
      detail: {
        path: "/security/monorepo/findings/SEC-12",
        ready: "SSE subscriber count exposed",
      },
    }),
  },
  {
    id: "delivery",
    name: "Delivery",
    server: "delivery",
    views: () => ({
      list: { path: "/deployments", ready: "Scout for LoL prod" },
      detail: {
        path: "/environments/scout-for-lol/prod",
        ready: "Recent deployments",
      },
    }),
  },
  {
    id: "errors",
    name: "Errors",
    server: "errors",
    views: (upstream) => ({
      list: { path: "/issues", ready: "scout-for-lol" },
      detail: {
        path: `/issues/${seededValue(upstream, "issue")}`,
        ready: "Stacktrace",
      },
    }),
  },
  {
    id: "flags",
    name: "Flags",
    server: "flags",
    views: () => ({
      list: { path: "/golink/prod", ready: "golink-writes-enabled" },
      detail: {
        path: "/golink/prod/golink-writes-enabled",
        ready: "golink-writes-enabled",
      },
    }),
  },
  {
    id: "golink",
    name: "Go link",
    server: "golink",
    views: () => ({
      list: { path: "/", ready: "k8s" },
      // Go link has no record page; the missing-link prompt is its detail.
      detail: { path: "/?missing=audit-probe", ready: "audit-probe" },
    }),
  },
  {
    id: "mail",
    name: "Mail",
    server: "mail",
    views: (upstream) => ({
      list: { path: "/", ready: "Weekly operations report" },
      detail: {
        path: `/messages/${seededValue(upstream, "report")}`,
        ready: "Weekly operations report",
      },
    }),
  },
  {
    id: "feeds",
    name: "Feeds",
    server: "feeds",
    views: () => ({
      list: { path: "/", ready: "Fixture entry 1" },
      // Feeds has no entry page; one feed's entries is its detail.
      detail: { path: "/feed/1", ready: "Fixture entry" },
    }),
  },
  {
    id: "charts",
    name: "Charts",
    server: "charts",
    views: () => ({
      list: { path: "/?fixture=demo", ready: "cert-manager" },
      detail: { path: "/?fixture=demo&expand=delivery", ready: "delivery" },
    }),
  },
  {
    id: "ci-cache",
    name: "CI cache",
    server: "ci-cache",
    views: () => ({
      list: { path: "/?fixture=demo", ready: "gradle" },
      detail: { path: "/?fixture=demo&ns=gradle", ready: "gradle" },
    }),
  },
  {
    id: "tracker",
    name: "Tracker",
    server: "tracker",
    views: () => ({
      list: { path: "/issues", ready: "Polish the issue creation flow" },
      detail: { path: "/issues/AI-1", ready: "Acceptance" },
    }),
  },
  {
    id: "artifacts",
    name: "Artifacts",
    server: "artifacts",
    views: (upstream) => ({
      list: { path: "/b/demo", ready: "Concept A" },
      detail: {
        path: `/a/${seededValue(upstream, "artifact")}`,
        ready: "Concept A",
      },
    }),
  },
  {
    id: "experiments",
    name: "Experiments",
    server: "experiments",
    views: (upstream) => ({
      list: { path: "/experiments", ready: "Shorter alert digests" },
      detail: {
        path: `/experiments/${seededValue(upstream, "experiment")}`,
        ready: "Shorter alert digests",
      },
    }),
  },
  {
    id: "agents",
    name: "Agents",
    server: "hub",
    views: () => ({
      list: { path: "/agents", ready: "Central Agent Registry Coordinator" },
      detail: {
        path: "/agents/claude-code%3Asess-macbook-registry-01",
        ready: "Central Agent Registry Coordinator",
      },
    }),
  },
  {
    id: "test-engine",
    name: "Test engine",
    server: "test-engine",
    views: (upstream) => ({
      list: { path: "/runs", ready: "#412 ci" },
      detail: {
        path: `/runs/${seededValue(upstream, "run")}`,
        ready: "reconciles offline edits",
      },
    }),
  },
  {
    id: "analytics",
    name: "Analytics",
    server: "analytics",
    views: () => ({
      list: { path: "/", ready: "scout-prod" },
      detail: {
        path: "/sessions/sess_scout-prod_d1_u0",
        ready: "Event Timeline",
      },
    }),
  },
];
