import type { DashboardId, DashboardSummary } from "./contract.ts";

export const BUILTIN_DASHBOARD_MAP: Readonly<
  Record<DashboardId, DashboardSummary>
> = {
  "website-metrics": {
    id: "website-metrics",
    name: "Website Metrics",
    description:
      "Unique visitors, organic search traffic, AI referrals, top pages, top referrers, locations, browsers/devices, and Web Vitals across all sites.",
    category: "web",
    defaultDays: 30,
    tileCount: 7,
  },
  "paid-acquisition": {
    id: "paid-acquisition",
    name: "Pinterest Traffic",
    description:
      "Pinterest-tagged traffic across sites and the Scout landing funnel.",
    category: "acquisition",
    defaultDays: 30,
    tileCount: 4,
  },
  "scout-growth": {
    id: "scout-growth",
    name: "Scout Growth & Retention",
    description:
      "Install funnel (installed -> first subscription -> first output), daily active guilds, core output mix, installs vs removals, removals by activation state, and Get Started CTA attribution.",
    category: "product",
    defaultDays: 90,
    tileCount: 6,
  },
  "scout-features": {
    id: "scout-features",
    name: "Scout Feature Usage",
    description:
      "Progression actions (Hall of Fame, challenges, duels), creation & consumption events, Discord slash commands by name, and voice questions by outcome.",
    category: "product",
    defaultDays: 90,
    tileCount: 4,
  },
  "storm-product": {
    id: "storm-product",
    name: "The Storm — Product Metrics",
    description:
      "Production human Minecraft players: DAU/WAU/MAU, daily new vs returning players, connected & active hours (Pacific days), playtime by mode, completed & first sessions, feature interactions, voice chat adoption and usage, Discord invites by surface, Pacific Monday cohort retention, and daily Discord archive stats (members, messages, joins and leaves, top channels).",
    category: "product",
    defaultDays: 90,
    tileCount: 14,
  },
  "streambot-usage": {
    id: "streambot-usage",
    name: "Streambot Usage",
    description:
      "Weekly active users, play requests by surface/placement/selection kind, remote commands, search-to-play 30m funnel, station starts, playlist actions, sign-ins, Listen vs Watch, errors by code, and page views by route.",
    category: "product",
    defaultDays: 90,
    tileCount: 13,
  },
};

export const BUILTIN_DASHBOARDS: readonly DashboardSummary[] = [
  BUILTIN_DASHBOARD_MAP["website-metrics"],
  BUILTIN_DASHBOARD_MAP["paid-acquisition"],
  BUILTIN_DASHBOARD_MAP["scout-growth"],
  BUILTIN_DASHBOARD_MAP["scout-features"],
  BUILTIN_DASHBOARD_MAP["storm-product"],
  BUILTIN_DASHBOARD_MAP["streambot-usage"],
];

type OpsFunnelStep = { readonly event: string; readonly label: string };
type OpsFunnelDefinition = {
  readonly id: string;
  readonly name: string;
  readonly steps: readonly OpsFunnelStep[];
};

function defineFunnel(
  id: string,
  name: string,
  steps: readonly (readonly [event: string, label: string])[],
): OpsFunnelDefinition {
  return {
    id,
    name,
    steps: steps.map(([event, label]) => ({ event, label })),
  };
}

export const OPS_FUNNEL_DEFINITIONS: readonly OpsFunnelDefinition[] = [
  defineFunnel("scout", "Scout Onboarding & Delivery", [
    ["guild_installed", "Guild Installed"],
    ["first_subscription_created", "First Subscription"],
    ["first_core_output_delivered", "First Output"],
    ["core_output_delivered", "Core Outputs"],
  ]),
  defineFunnel("storm", "The Storm Player Funnel", [
    ["storm_server_address_copied", "Address Copied"],
    ["storm_session_started", "Session Started"],
    ["storm_feature_interacted", "Feature Interacted"],
    ["storm_session_ended", "Session Completed"],
  ]),
  defineFunnel("streambot", "Streambot Engagement", [
    ["streambot_web_signed_in", "Web Signed In"],
    ["streambot_search_performed", "Search Performed"],
    ["streambot_play_requested", "Play Requested"],
  ]),
];
