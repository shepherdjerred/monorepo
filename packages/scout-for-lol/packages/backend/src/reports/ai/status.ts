import type { DiscordAccountId, DiscordGuildId } from "@scout-for-lol/data";
import {
  ReportAiEditStatusSchema,
  type ReportAiEditStatus,
} from "@scout-for-lol/data";
import configuration from "#src/configuration.ts";
import { reportAiModel } from "#src/config/dynamic.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import { durableReportAiQuotaStatus } from "#src/temporal/durable-quota.ts";

export async function getReportAiEditStatus(params: {
  guildId: DiscordGuildId;
  userId: DiscordAccountId;
}): Promise<ReportAiEditStatus> {
  const model = reportAiModel();
  const featureEnabled = await isPolicyEnabled("ai_reports_enabled", {
    server: params.guildId,
    user: params.userId,
  });
  const exempt = await isPolicyEnabled("ai_reports_unlimited", {
    server: params.guildId,
    user: params.userId,
  });
  const hasRequiredProviderKey = configuration.inferenceConfigured;
  const disabledReason = featureEnabled
    ? hasRequiredProviderKey
      ? null
      : "No OpenAI credentials are configured."
    : "AI report editing is not enabled for this server.";
  const quota = await durableReportAiQuotaStatus(params, { exempt });

  return ReportAiEditStatusSchema.parse({
    enabled: featureEnabled && hasRequiredProviderKey,
    disabledReason,
    model,
    exempt,
    quota: quota.quota,
    activeRun: quota.activeRun,
  });
}
