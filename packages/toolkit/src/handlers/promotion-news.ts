import { parseArgs } from "node:util";
import type { HubToolkitRouter } from "#lib/hub/trpc-contract.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import { z } from "zod";

import { timedFetch } from "#lib/trpc-link.ts";

export const PROMOTION_NEWS_USAGE = `toolkit promotion news list
toolkit promotion news show DRAFT_ID
toolkit promotion news approve DRAFT_ID --revision SHA256 --target TARGET [--target TARGET ...]
toolkit promotion news revise DRAFT_ID --revision SHA256 --target TARGET --copy-file FILE [--title TITLE]
toolkit promotion news reject DRAFT_ID --revision SHA256
toolkit promotion news resume-scan

Draft IDs are Pacific dates. Approval pins the exact revision and explicitly selected destinations.
Use --dry-run to view the request without contacting Hub.`;

const DateSchema = z.iso.date();
const RevisionSchema = z.hash("sha256");
const TargetSchema = z.string().regex(/^[a-z0-9-]+$/);
const CommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal(["list", "resume-scan"]) }),
  z.strictObject({ action: z.literal("show"), id: DateSchema }),
  z.strictObject({
    action: z.literal("reject"),
    id: DateSchema,
    revision: RevisionSchema,
  }),
  z.strictObject({
    action: z.literal("approve"),
    id: DateSchema,
    revision: RevisionSchema,
    targetIds: z.array(TargetSchema).min(1),
  }),
  z.strictObject({
    action: z.literal("revise"),
    id: DateSchema,
    revision: RevisionSchema,
    targetIds: z.tuple([TargetSchema]),
    copyFile: z.string().min(1),
    title: z.string().trim().min(1).max(300).optional(),
  }),
]);

async function loadRevision(
  command: Extract<z.infer<typeof CommandSchema>, { action: "revise" }>,
) {
  const { copyFile, targetIds, ...input } = command;
  const file = Bun.file(copyFile);
  if (!(await file.exists()) || file.size > 20_000)
    throw new Error("Expected a UTF-8 news copy file of at most 20 KB");
  const body = await file.text();
  return {
    ...input,
    targetId: targetIds[0],
    body: z.string().trim().min(1).max(5000).parse(body),
  };
}

export async function promotionNewsRequest(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      revision: { type: "string" },
      target: { type: "string", multiple: true, default: [] },
      "copy-file": { type: "string" },
      title: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const [action, id] = positionals;
  if (positionals.length > 2) throw new Error(PROMOTION_NEWS_USAGE);
  const options = Object.fromEntries(
    Object.entries({
      id,
      revision: values.revision,
      targetIds: values.target.length > 0 ? values.target : undefined,
      copyFile: values["copy-file"],
      title: values.title,
    }).filter(([, value]) => value !== undefined),
  );
  const parsed = CommandSchema.safeParse({ action, ...options });
  if (!parsed.success) throw new Error(PROMOTION_NEWS_USAGE);
  const input =
    parsed.data.action === "revise"
      ? await loadRevision(parsed.data)
      : parsed.data;
  return {
    dryRun: values["dry-run"],
    url: new URL("/trpc/promotion.newsReview", APP_HOSTS.hub).href,
    input,
  };
}

const TrpcErrorDataSchema = z.object({ httpStatus: z.number().optional() });

export async function requestPromotionNews(
  request: Awaited<ReturnType<typeof promotionNewsRequest>>,
) {
  const origin = new URL(request.url).origin;
  const client = createTRPCClient({
    router: routerType<HubToolkitRouter>(),
    links: [
      httpLink({
        url: `${origin}/trpc`,
        headers: { Origin: origin },
        fetch: timedFetch(15_000),
      }),
    ],
  });
  try {
    const result = await client.promotion.newsReview.mutate(request.input);
    return JSON.stringify(result);
  } catch (error) {
    if (error instanceof TRPCClientError) {
      const data: unknown = error.data;
      const status = TrpcErrorDataSchema.safeParse(data).data?.httpStatus;
      throw new Error(
        `Promotion news request failed (${String(status ?? error.message)}): ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
}
