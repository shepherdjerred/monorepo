import {
  BellIcon,
  BotIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  Clock3Icon,
  CompassIcon,
  FilmIcon,
  GraduationCapIcon,
  InboxIcon,
  ListIcon,
  ListChecksIcon,
  Music2Icon,
  PackageIcon,
  SearchIcon,
} from "lucide-react";
import { z } from "zod";
import {
  CaseIdSchema,
  ProductSchema,
  QueueFilterSchema,
  StateSchema,
  type DeliveryState,
  type TriageSchema,
} from "@shepherdjerred/ops-model/support/contract.ts";

import type { TrackerSearchResultSchema } from "@shepherdjerred/ops-model/support/tracker-issues.ts";

type TriageChange = Pick<
  z.input<typeof TriageSchema>,
  "state" | "priority" | "kind" | "dueAt"
>;
export type CaseChange =
  | { readonly action: "claim" | "discardDraft" }
  | { readonly action: "note" | "approve"; readonly body: string }
  | { readonly action: "draftFromCode"; readonly question: string }
  | {
      readonly action: "trackerCreate";
      readonly title: string;
      readonly summary: string;
    }
  | { readonly action: "triage"; readonly fields: TriageChange }
  | { readonly action: "link"; readonly trackerId: string | null };

export type CaseActions = {
  readonly busy: boolean;
  readonly canDraftFromCode: boolean;
  readonly error: string | undefined;
  readonly clearError: () => void;
  readonly run: (
    change: CaseChange,
    revision: number,
    onSuccess?: () => void,
  ) => void;
  readonly searchTracker: (
    query: string,
    signal: AbortSignal,
  ) => Promise<z.output<typeof TrackerSearchResultSchema>>;
};

export const PRODUCT_IDS = ProductSchema.options;

export const PRODUCTS = {
  scout: { label: "Scout for LoL", icon: CompassIcon },
  media: { label: "Media", icon: FilmIcon },
  streambot: { label: "Streambot", icon: Music2Icon },
  tsmc: { label: "TSMC", icon: PackageIcon },
  bsk: { label: "Better Skill Capped", icon: GraduationCapIcon },
} as const;

export const STATES = StateSchema.options;

export const CHANNEL_LABELS = {
  manual: "Manual intake",
  "scout-discord": "Discord DM",
  "scout-web": "Scout web",
  "github-issue": "GitHub issue",
  media: "Title report",
  "streambot-web": "Web remote",
  minecraft: "Minecraft /ticket",
  "bsk-web": "Lesson support",
} as const;

export const DELIVERY_LABELS: Readonly<Record<DeliveryState, string>> = {
  pending: "Queued",
  sending: "Sending",
  delivered: "Delivered",
  failed: "Delivery failed",
  unknown: "Delivery unknown",
};

export const VIEW_IDS = [
  ...STATES,
  "all",
  ...QueueFilterSchema.options,
  "tracker-followups",
] as const;
export type InboxView = (typeof VIEW_IDS)[number];

export const VIEWS = {
  "needs-reply": { label: "Needs reply", icon: InboxIcon },
  investigating: { label: "Investigating", icon: SearchIcon },
  "waiting-on-customer": { label: "Waiting on customer", icon: Clock3Icon },
  resolved: { label: "Resolved", icon: CircleCheckIcon },
  all: { label: "All cases", icon: ListIcon },
  drafts: { label: "Drafts to review", icon: BotIcon },
  overdue: { label: "Overdue", icon: BellIcon },
  "delivery-problems": { label: "Delivery problems", icon: CircleAlertIcon },
  "tracker-followups": {
    label: "Tracker follow-ups",
    icon: ListChecksIcon,
  },
} as const;

export const InboxSearchSchema = z.object({
  view: z.enum(VIEW_IDS),
  product: ProductSchema,
  case: CaseIdSchema,
  q: z.string().trim().max(120),
});

export type InboxSearch = {
  [K in keyof z.infer<typeof InboxSearchSchema>]?:
    | z.infer<typeof InboxSearchSchema>[K]
    | undefined;
};

export function inboxHref(search: InboxSearch): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value !== undefined && value !== "") params.set(key, value);
  }
  const query = params.toString();
  return query === "" ? "/" : `/?${query}`;
}
