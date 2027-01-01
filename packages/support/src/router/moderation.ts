import type { PrismaClient } from "#prisma/client.ts";
import type { ConsoleEnv } from "@shepherdjerred/console-server";
import type { createContentModeration } from "@shepherdjerred/llm-runtime";
import {
  CaseIdSchema,
  caseNumber,
  EnvironmentSchema,
  productContexts,
  ProductSchema,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { Hono } from "hono";
import { z } from "zod";
import type { createScoutImageReader } from "#src/adapters/scout-image-reader.ts";
import {
  contentState,
  textFingerprint,
} from "#src/store/moderation-projection.ts";
import { moderateSupportBatch } from "#src/store/moderation-queue.ts";

type Options = {
  db: PrismaClient;
  origin: string;
  enabled: () => Promise<boolean>;
  readImage: ReturnType<typeof createScoutImageReader>;
  classify: ReturnType<typeof createContentModeration> | undefined;
};

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

async function lookupContext(
  db: PrismaClient,
  number: number,
  source?: string,
) {
  if (source === undefined || source === "diagnosticRef") return null;
  const record = await db.supportCase.findUnique({
    where: { number },
    select: { product: true, context: true },
  });
  if (record === null) return null;
  const context = productContexts[ProductSchema.parse(record.product)].parse(
    record.context,
  );
  return (
    Object.entries(context).find(([field]) => field === source)?.[1] ?? null
  );
}

async function lookupText(db: PrismaClient, number: number, key: string) {
  if (key === "title" || key === "requester") {
    const record = await db.supportCase.findUnique({
      where: { number },
      select: { title: true, requester: true },
    });
    return record?.[key] ?? null;
  }
  const [kind, source] = key.split(":", 2);
  if (kind === "context") return lookupContext(db, number, source);
  const id = z.uuid().safeParse(source);
  if (!id.success || (kind !== "message" && kind !== "author")) return null;
  const message = await db.supportMessage.findFirst({
    where: { caseNumber: number, id: id.data, kind: "inbound" },
    select: { body: true, author: true },
  });
  return message?.[kind === "message" ? "body" : "author"] ?? null;
}

async function renderImage(
  { db, readImage }: Options,
  ref: { number: number; key: string },
  permitted: (digest: string) => boolean,
) {
  const { number, key } = ref;
  const id = z.uuid().safeParse(key.slice("scout-image:".length));
  const image = id.success
    ? await db.scoutAttachment.findFirst({
        where: {
          id: id.data,
          state: "STORED",
          message: { supportCase: { number, product: "scout" } },
        },
        include: {
          message: {
            select: { supportCase: { select: { environment: true } } },
          },
        },
      })
    : null;
  if (
    image?.digest == null ||
    image.environment !== image.message?.supportCase.environment ||
    !permitted(image.digest)
  )
    return Response.json(
      { error: "Image unavailable" },
      { status: 404, headers: privateHeaders },
    );
  try {
    const { bytes, contentType } = await readImage({
      ...image,
      caseNumber: number,
      digest: image.digest,
      environment: EnvironmentSchema.parse(image.environment),
    });
    return new Response(bytes, {
      headers: { ...privateHeaders, "Content-Type": contentType },
    });
  } catch {
    return Response.json(
      { error: "Image storage unavailable" },
      { status: 503, headers: privateHeaders },
    );
  }
}

export function installModerationRoutes(
  app: Hono<ConsoleEnv>,
  options: Options,
) {
  const { db, origin, enabled, classify, readImage } = options;
  app.post("/api/support-content/:caseId/:key/retry", async (ctx) => {
    const actor = await ctx.var.identity();
    if (actor.kind !== "viewer")
      return ctx.json({ error: "Unauthorized" }, 401, privateHeaders);
    if (ctx.req.header("origin") !== origin)
      return ctx.json({ error: "Unexpected origin" }, 403, privateHeaders);
    const ref = CaseIdSchema.safeParse(ctx.req.param("caseId"));
    if (!ref.success || !(await enabled()))
      return ctx.json({ error: "Content unavailable" }, 404, privateHeaders);
    const retried = await db.supportModerationCheck.updateMany({
      where: {
        supportCase: { number: caseNumber(ref.data) },
        sourceKey: ctx.req.param("key"),
        state: "unavailable",
      },
      data: { attempt: 0n, nextAttempt: new Date(), state: "pending" },
    });
    return ctx.json({ queued: retried.count === 1 }, 200, privateHeaders);
  });
  app.post("/internal/moderation/drain", async (ctx) => {
    const identity = await ctx.var.identity();
    if (
      identity.kind !== "machine" ||
      !identity.scopes.includes("support:moderation:drain")
    )
      return ctx.json({ error: "Unauthorized" }, 401, privateHeaders);
    const active = await enabled();
    if (classify === undefined || !active)
      return ctx.json({ candidates: 0, processed: 0 }, 200, privateHeaders);
    return ctx.json(
      await moderateSupportBatch(db, classify, readImage),
      200,
      privateHeaders,
    );
  });
  app.on(["GET", "POST"], "/api/support-content/:caseId/:key", async (ctx) => {
    const actor = await ctx.var.identity();
    if (actor.kind !== "viewer")
      return ctx.json({ error: "Unauthorized" }, 401, privateHeaders);
    const reveal = ctx.req.method === "POST";
    if (reveal && ctx.req.header("origin") !== origin)
      return ctx.json({ error: "Unexpected origin" }, 403, privateHeaders);
    const ref = CaseIdSchema.safeParse(ctx.req.param("caseId"));
    const key = ctx.req.param("key");
    if (!ref.success || !(await enabled()))
      return ctx.json({ error: "Content unavailable" }, 404, privateHeaders);
    const number = caseNumber(ref.data);
    const check = await db.supportModerationCheck.findFirst({
      where: { supportCase: { number }, sourceKey: key },
    });
    const permitted = (fingerprint: string) => {
      const state = contentState(check ?? undefined, fingerprint);
      return state === "cleared" || (reveal && state === "flagged");
    };
    if (key.startsWith("scout-image:"))
      return renderImage(options, { number, key }, permitted);
    const body = await lookupText(db, number, key);
    if (body === null || !permitted(textFingerprint(body)))
      return ctx.json({ error: "Text unavailable" }, 404, privateHeaders);
    return ctx.json({ body }, 200, privateHeaders);
  });
}
