import type { DiscordAccountId } from "@scout-for-lol/domain/identity/discord.ts";
import { supportAdapterClient } from "@shepherdjerred/ops-clients/support/client.ts";
import { scoutSupportAdapter } from "@shepherdjerred/ops-clients/support/scout.ts";
import type { TRPCError } from "@trpc/server";
import { z } from "zod";
import configuration, { resolveEnvironment } from "#src/configuration.ts";
import { prisma } from "#src/database/index.ts";
import {
  lockScoutSupportSender,
  scoutLegacySupportFrozen,
} from "#src/support/sender-throttle.ts";

const ReadySchema = z.object({ ready: z.literal(true) });
const TokenSchema = z.string().min(32);
const supportUrl = "http://support.support.svc.cluster.local:7486";

export function configuredScoutSupportDelivery() {
  const environment = configuration.temporalNamespace;
  const token = TokenSchema.safeParse(Bun.env["SCOUT_SUPPORT_DELIVERY_TOKEN"]);
  if (environment === "dev" || !token.success) return;
  return {
    environment,
    adapter: supportAdapterClient({ url: supportUrl, token: token.data }),
  };
}

export async function readyScoutWebAdapter(unavailable: () => TRPCError) {
  const environment = resolveEnvironment();
  const token = TokenSchema.safeParse(Bun.env["SCOUT_SUPPORT_INTAKE_TOKEN"]);
  if (environment === "dev" || !token.success) throw unavailable();
  const adapter = scoutSupportAdapter(environment, {
    url: supportUrl,
    token: token.data,
    timeoutMs: 5000,
  });
  if (!ReadySchema.safeParse(await adapter.status("WEB")).success)
    throw unavailable();
  return adapter;
}

export function withFrozenScoutSupportSender<T>(
  discordId: DiscordAccountId,
  operate: () => Promise<T>,
  unavailable: () => TRPCError,
) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      await lockScoutSupportSender(tx, discordId);
      if (!(await scoutLegacySupportFrozen(tx))) throw unavailable();
      return operate();
    },
    { maxWait: 3000, timeout: 35_000 },
  );
}
