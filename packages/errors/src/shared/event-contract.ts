import { z } from "zod";

export const EventListItemSchema = z.object({
  id: z.uuid(),
  eventId: z.string(),
  issueId: z.uuid(),
  projectId: z.number().int().positive(),
  timestamp: z.string(),
  ingestedAt: z.string(),
  release: z.string().nullable(),
  environment: z.string().nullable(),
  platform: z.string().nullable(),
  level: z.string(),
  transaction: z.string(),
});
export type EventListItem = z.infer<typeof EventListItemSchema>;

export const EventListResponseSchema = z.object({
  items: z.array(EventListItemSchema),
  nextCursor: z.string().nullable(),
});
export type EventListResponse = z.infer<typeof EventListResponseSchema>;

export const StackFrameViewSchema = z.object({
  filename: z.string().nullable(),
  module: z.string().nullable(),
  function: z.string().nullable(),
  lineno: z.number().int().nullable(),
  colno: z.number().int().nullable(),
  inApp: z.boolean(),
  preContext: z.array(z.string()),
  contextLine: z.string().nullable(),
  postContext: z.array(z.string()),
  vars: z.record(z.string(), z.unknown()).nullable(),
});
export type StackFrameView = z.infer<typeof StackFrameViewSchema>;

export const ExceptionViewSchema = z.object({
  type: z.string(),
  value: z.string(),
  mechanismType: z.string().nullable(),
  handled: z.boolean().nullable(),
  frames: z.array(StackFrameViewSchema),
});
export type ExceptionView = z.infer<typeof ExceptionViewSchema>;

export const BreadcrumbViewSchema = z.object({
  timestamp: z.string().nullable(),
  type: z.string().nullable(),
  category: z.string().nullable(),
  level: z.string().nullable(),
  message: z.string().nullable(),
  data: z.record(z.string(), z.unknown()).nullable(),
});
export type BreadcrumbView = z.infer<typeof BreadcrumbViewSchema>;

/** Evidence about an event that another tool holds. */
export const EventLinkSchema = z.object({
  kind: z.enum(["trace", "logs", "temporal", "release"]),
  label: z.string(),
  url: z.url(),
});
export type EventLink = z.infer<typeof EventLinkSchema>;

export const EventDetailSchema = EventListItemSchema.extend({
  stacktraceMd: z.string(),
  /** The HTTP method and route, such as `POST /trpc/issues.update`. */
  requestLine: z.string().nullable(),
  /** The operation, Temporal Activity or component that failed. */
  operation: z.string().nullable(),
  links: z.array(EventLinkSchema),
  /** The thrown error is last; each cause comes before what it caused. */
  exceptions: z.array(ExceptionViewSchema),
  breadcrumbs: z.array(BreadcrumbViewSchema),
  tags: z.record(z.string(), z.string()),
  contexts: z.record(z.string(), z.unknown()),
  request: z.record(z.string(), z.unknown()).nullable(),
  sdk: z
    .object({
      name: z.string().nullable(),
      version: z.string().nullable(),
    })
    .nullable(),
  rawData: z.record(z.string(), z.unknown()),
});
export type EventDetail = z.infer<typeof EventDetailSchema>;

/** Markdown bullet lines for what was running and links to external evidence. */
export function formatEventFactLines(event: EventDetail): string[] {
  const facts = [
    ["Request", event.requestLine],
    ["Operation", event.operation],
    ["Release", event.release],
    ["Environment", event.environment],
  ] as const;
  return [
    ...facts.flatMap(([label, value]) =>
      value === null ? [] : [`- **${label}:** ${value}`],
    ),
    ...event.links.map((link) => `- **${link.label}:** ${link.url}`),
  ];
}

/** Markdown section for request and contexts; stacktrace already lists tags. */
export function formatEventContextLines(event: EventDetail): string[] {
  const contexts = [
    ...(event.request === null ? [] : ([["request", event.request]] as const)),
    ...Object.entries(event.contexts),
  ];
  return contexts.length === 0
    ? []
    : [
        "",
        "### Context",
        "",
        ...contexts.map(
          ([name, value]) => `- **${name}:** \`${JSON.stringify(value)}\``,
        ),
      ];
}

/** Markdown rendering for a single event detail view. */
export function formatEventDetailMarkdown(event: EventDetail): string {
  return [
    `## Event: ${event.eventId}`,
    "",
    `- **ID:** ${event.id}`,
    `- **Event ID:** ${event.eventId}`,
    `- **Issue ID:** ${event.issueId}`,
    `- **Project ID:** ${String(event.projectId)}`,
    `- **Level:** ${event.level}`,
    `- **Timestamp:** ${event.timestamp}`,
    `- **Ingested:** ${event.ingestedAt}`,
    ...formatEventFactLines(event),
    ...(event.stacktraceMd.length > 0
      ? ["", "### Stacktrace", "", event.stacktraceMd.trimEnd()]
      : []),
    ...formatEventContextLines(event),
  ].join("\n");
}
