import { DiscordAccountIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import {
  authorizePrivateImageRequest,
  PRIVATE_IMAGE_HEADERS,
} from "#src/http/private-image.ts";
import { prisma } from "#src/database/index.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { isScoutOperator } from "#src/operations/operator-allowlist.ts";
import {
  readScreenshot,
  validateScreenshot,
} from "#src/support/screenshots.ts";
import { findCentralScreenshot } from "#src/support/central-attachments.ts";
import { scoutSupportHistoryMode } from "#src/support/intake.ts";
import { createLogger } from "#src/logger.ts";
import { machineCredentialMatches } from "#src/operations/machine-credential.ts";
import { configuredSupportImageReaderToken } from "#src/support/config.ts";

const logger = createLogger("support-screenshot");
const servicePath = /^\/api\/internal\/support\/screenshots\/([^/]+)$/u;

type StoredScreenshot = {
  name: string;
  size: number | bigint;
  contentType: string;
  objectKey: string;
  digest: string | null;
};

async function serveScreenshot(file: StoredScreenshot): Promise<Response> {
  const bytes = await readScreenshot(file.objectKey);
  validateScreenshot(bytes, file.contentType);
  if (
    bytes.length !== Number(file.size) ||
    file.digest === null ||
    new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== file.digest
  )
    throw new Error("Stored screenshot integrity mismatch");
  return new Response(Buffer.from(bytes), {
    headers: {
      ...PRIVATE_IMAGE_HEADERS,
      "Content-Type": file.contentType,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

export async function handleSupportScreenshotService(
  request: Request,
  url: URL,
  token?: string,
): Promise<Response | null> {
  const match = servicePath.exec(url.pathname);
  if (match === null) return null;
  const expectedToken = token ?? configuredSupportImageReaderToken();
  const headers = PRIVATE_IMAGE_HEADERS;
  if (expectedToken === undefined)
    return new Response("Not found", { status: 404, headers });
  if (
    !machineCredentialMatches(
      request.headers.get("authorization") ?? "",
      `Bearer ${expectedToken}`,
    )
  )
    return new Response("Not authorized", { status: 401, headers });
  if (request.method !== "GET")
    return new Response("Method not allowed", { status: 405, headers });
  const id = z.uuid().safeParse(match[1]);
  const requester = DiscordAccountIdSchema.safeParse(
    request.headers.get("x-scout-support-requester"),
  );
  const caseId = request.headers.get("x-scout-support-case");
  if (caseId === null || caseId === "" || !id.success || !requester.success)
    return new Response("Not found", { status: 404, headers });
  try {
    return await serveScreenshot(
      await findCentralScreenshot(requester.data, id.data, false, caseId),
    );
  } catch (error) {
    if (error instanceof TRPCError && error.code === "NOT_FOUND")
      return new Response("Not found", { status: 404, headers });
    logger.warn("Support service screenshot could not be served", {
      attachmentId: id.data,
    });
    return new Response("Screenshot temporarily unavailable", {
      status: 503,
      headers,
    });
  }
}

export async function handleSupportScreenshot(
  request: Request,
  url: URL,
): Promise<Response | null> {
  const authorized = await authorizePrivateImageRequest(
    request,
    url,
    /^\/api\/support\/screenshots\/([^/]+)$/,
  );
  if (authorized === null) return null;
  if (authorized.kind === "response") return authorized.response;
  const headers = PRIVATE_IMAGE_HEADERS;
  const { user } = authorized;
  // Support conversations belong to a Discord sender, so an account without
  // Discord has none.
  if (user.discordId === null)
    return new Response("Not found", { status: 404, headers });
  try {
    const operator = isScoutOperator(user.discordId);
    const file =
      (await scoutSupportHistoryMode()) === "central"
        ? await findCentralScreenshot(user.discordId, authorized.id, operator)
        : await prisma.supportAttachment.findFirst({
            where: {
              id: authorized.id,
              status: "STORED",
              ...(operator
                ? {}
                : { conversation: { discordId: user.discordId } }),
            },
          });
    if (file === null)
      return new Response("Not found", { status: 404, headers });
    return await serveScreenshot(file);
  } catch (error) {
    if (error instanceof TRPCError && error.code === "NOT_FOUND")
      return new Response("Not found", { status: 404, headers });
    logger.warn("Private screenshot could not be served", {
      attachmentId: authorized.id,
    });
    return new Response("Screenshot temporarily unavailable", {
      status: 503,
      headers,
    });
  }
}
