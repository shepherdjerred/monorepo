import { z } from "zod";
import {
  FunnelOutputSchema,
  RetentionOutputSchema,
  StageFilterSchema,
  TrendsOutputSchema,
} from "./contract.ts";

export const DashboardIdSchema = z.enum([
  "website-metrics",
  "paid-acquisition",
  "scout-growth",
  "scout-features",
  "storm-product",
  "streambot-usage",
  "console-latency",
]);
export type DashboardId = z.infer<typeof DashboardIdSchema>;

export const DashboardSummarySchema = z.object({
  id: DashboardIdSchema,
  name: z.string(),
  description: z.string(),
  category: z.enum(["web", "acquisition", "product", "operations"]),
  defaultDays: z.number().int().positive(),
  tileCount: z.number().int().positive(),
});
export type DashboardSummary = z.infer<typeof DashboardSummarySchema>;

export const DashboardInputSchema = z.object({
  id: DashboardIdSchema,
  days: z.number().int().min(1).max(365).optional(),
  siteKey: z.string().min(1).max(64).optional(),
  stage: StageFilterSchema.default("prod"),
});
export type DashboardInput = z.infer<typeof DashboardInputSchema>;

const DashboardTableCellSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);
export type DashboardTableCell = z.infer<typeof DashboardTableCellSchema>;

const DashboardTileBaseSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
});

const DashboardTileSchema = z.discriminatedUnion("kind", [
  DashboardTileBaseSchema.extend({
    kind: z.literal("trend"),
    display: z.enum(["line", "stacked_bar", "bar"]).default("line"),
    data: TrendsOutputSchema,
  }),
  DashboardTileBaseSchema.extend({
    kind: z.literal("funnel"),
    data: FunnelOutputSchema,
  }),
  DashboardTileBaseSchema.extend({
    kind: z.literal("retention"),
    data: RetentionOutputSchema,
  }),
  DashboardTileBaseSchema.extend({
    kind: z.literal("table"),
    /** Says why there are no rows. */
    emptyMessage: z.string().optional(),
    columns: z.array(z.string()),
    rows: z.array(z.record(z.string(), DashboardTableCellSchema)),
  }),
  DashboardTileBaseSchema.extend({
    kind: z.literal("stat"),
    items: z.array(
      z.object({
        label: z.string(),
        value: z.number(),
        unit: z.string().optional(),
      }),
    ),
  }),
]);
export type DashboardTile = z.infer<typeof DashboardTileSchema>;

export const DashboardOutputSchema = z.object({
  id: DashboardIdSchema,
  name: z.string(),
  description: z.string(),
  windowDays: z.number().int().positive(),
  generatedAt: z.string(),
  /** Something the reader must know before trusting the tiles. */
  notice: z.string().optional(),
  tiles: z.array(DashboardTileSchema),
});
export type DashboardOutput = z.infer<typeof DashboardOutputSchema>;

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
  "console-latency": {
    id: "console-latency",
    name: "Console Latency",
    description:
      "How long operator console pages take to become usable, by route, and the API calls that take 500 ms or more.",
    category: "operations",
    defaultDays: 7,
    tileCount: 2,
  },
};

export const BUILTIN_DASHBOARDS: readonly DashboardSummary[] = [
  BUILTIN_DASHBOARD_MAP["website-metrics"],
  BUILTIN_DASHBOARD_MAP["paid-acquisition"],
  BUILTIN_DASHBOARD_MAP["scout-growth"],
  BUILTIN_DASHBOARD_MAP["scout-features"],
  BUILTIN_DASHBOARD_MAP["storm-product"],
  BUILTIN_DASHBOARD_MAP["streambot-usage"],
  BUILTIN_DASHBOARD_MAP["console-latency"],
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
