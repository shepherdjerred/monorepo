/**
 * GET /api/dev/login[?discordId=...&username=...&returnTo=/app/...]
 * GET /api/dev/login?persona=riot-linked|nothing-linked|no-discord
 *
 * Dev-only instant sign-in: mints a real session for a chosen (or fake
 * default) Discord user without the Discord OAuth round-trip, so local UI
 * work can be screenshotted/verified without a browser click-through.
 *
 * Only ever registered by http-server.ts when `configuration.environment
 * === "dev"` — the assertion below is belt-and-suspenders in case this
 * function is ever called from anywhere else.
 */

import { z } from "zod";
import { ensureDiscordUser } from "#src/database/identity/account.ts";
import { devAccountId } from "#src/database/identity/dev-account.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  buildCookie,
  generateCsrfToken,
  getAppOrigin,
  safeReturnTo,
} from "#src/trpc/auth-web-helpers.ts";
import { CSRF_COOKIE, SESSION_COOKIE } from "#src/trpc/context.ts";
import { signSession } from "#src/trpc/jwt.ts";
import {
  DEV_PERSONAS,
  DevPersonaNameSchema,
  type DevPersonaName,
} from "#src/configuration/dev-persona.ts";
import { DiscordAccountIdSchema, type ScoutUserId } from "@scout-for-lol/data";
import { createLogger } from "#src/logger.ts";
import configuration from "#src/configuration.ts";

const logger = createLogger("dev-login");

/** Stable placeholder Discord ID used when `?discordId=` is omitted. */
export const DEV_LOGIN_DEFAULT_DISCORD_ID = "000000000000000001";
const DEV_LOGIN_DEFAULT_USERNAME = "Dev Test User";

/** Short-lived on purpose: this is a re-mintable throwaway, not a real login. */
const DEV_LOGIN_TTL_SECONDS = 24 * 60 * 60;

export async function handleDevLogin(
  request: Request,
  prisma: Pick<ExtendedPrismaClient, "$transaction">,
): Promise<Response> {
  if (configuration.environment !== "dev") {
    throw new Error(
      "handleDevLogin invoked outside environment=dev — this must never happen",
    );
  }

  const url = new URL(request.url);
  const persona = DevPersonaNameSchema.nullable().safeParse(
    url.searchParams.get("persona"),
  );
  if (!persona.success) {
    return badRequest("persona", persona.error);
  }
  if (persona.data !== null) {
    const accountId = await ensureDevPersona(prisma, persona.data);
    logger.info(`Dev login minted for persona ${persona.data}`);
    return await signedInResponse(accountId, url);
  }
  const rawDiscordId = url.searchParams.get("discordId");
  const discordIdResult = DiscordAccountIdSchema.safeParse(
    rawDiscordId ?? DEV_LOGIN_DEFAULT_DISCORD_ID,
  );
  if (!discordIdResult.success) {
    return badRequest("discordId", discordIdResult.error);
  }
  const discordId = discordIdResult.data;
  // Only overwrite an existing user's username when one was explicitly passed;
  // an ID-only login (the documented `--discord-id` flow) must not clobber a
  // real user's `discordUsername` with the placeholder. The default is applied
  // only when creating a new row.
  const requestedUsername = url.searchParams.get("username");
  const username = requestedUsername ?? DEV_LOGIN_DEFAULT_USERNAME;

  const account = await ensureDiscordUser(prisma, {
    discordId,
    newAccountId: devAccountId(discordId),
    update:
      requestedUsername === null ? {} : { discordUsername: requestedUsername },
    create: { discordUsername: username, discordAvatar: null },
  });

  logger.info(`Dev login minted for discordId=${discordId} (${username})`);
  return await signedInResponse(account.id, url);
}

function badRequest(param: string, error: z.ZodError): Response {
  return new Response(
    `Invalid ${param} query param: ${z.prettifyError(error)}`,
    { status: 400, headers: { "Content-Type": "text/plain" } },
  );
}

/** The persona's account, made whole again on every sign-in. */
async function ensureDevPersona(
  prisma: Pick<ExtendedPrismaClient, "$transaction">,
  name: DevPersonaName,
): Promise<ScoutUserId> {
  const { username, discordId, riot } = DEV_PERSONAS[name];
  const id = devAccountId(discordId ?? name);
  const profile = { discordUsername: username, discordAvatar: null };
  if (discordId !== null) {
    await ensureDiscordUser(prisma, {
      discordId,
      newAccountId: id,
      update: profile,
      create: profile,
    });
  }
  await prisma.$transaction(async (tx) => {
    if (discordId === null) {
      await tx.user.upsert({
        where: { id },
        update: profile,
        create: { id, ...profile },
      });
    }
    if (riot === null) return;
    const { puuid, ...riotId } = riot;
    const link = { ownerId: id, ...riotId, verifiedAt: new Date() };
    await tx.riotAccountPreference.upsert({
      where: { puuid },
      update: link,
      create: { puuid, ...link },
    });
  });
  return id;
}

async function signedInResponse(
  accountId: ScoutUserId,
  url: URL,
): Promise<Response> {
  const { jwt } = await signSession({
    userId: accountId,
    ttlSeconds: DEV_LOGIN_TTL_SECONDS,
  });
  const csrfToken = generateCsrfToken();

  const appOrigin = getAppOrigin();
  const isHttps = appOrigin.startsWith("https://");
  const returnTo = safeReturnTo(url.searchParams.get("returnTo"));

  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    buildCookie({
      name: SESSION_COOKIE,
      value: jwt,
      maxAgeSeconds: DEV_LOGIN_TTL_SECONDS,
      httpOnly: true,
      secure: isHttps,
      sameSite: "Strict",
    }),
  );
  headers.append(
    "Set-Cookie",
    buildCookie({
      name: CSRF_COOKIE,
      value: csrfToken,
      maxAgeSeconds: DEV_LOGIN_TTL_SECONDS,
      httpOnly: false,
      secure: isHttps,
      sameSite: "Strict",
    }),
  );
  headers.set("Location", `${appOrigin}${returnTo}`);

  return new Response(null, { status: 302, headers });
}
