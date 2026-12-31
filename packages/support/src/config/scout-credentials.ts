import { z } from "zod";
import {
  adapterScope,
  scoutAttachmentWorkerScope,
  scoutDeliveryScope,
  scoutNotificationWorkerScope,
} from "#src/access.ts";

const ScoutPasswordSchema = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(32).optional(),
);

export const ScoutCredentialSchema = z.object({
  SUPPORT_SCOUT_WEB_BETA_TOKEN: ScoutPasswordSchema,
  SUPPORT_SCOUT_WEB_PROD_TOKEN: ScoutPasswordSchema,
  SUPPORT_SCOUT_DISCORD_BETA_TOKEN: ScoutPasswordSchema,
  SUPPORT_SCOUT_DISCORD_PROD_TOKEN: ScoutPasswordSchema,
  SUPPORT_SCOUT_DELIVERY_BETA_TOKEN: ScoutPasswordSchema,
  SUPPORT_SCOUT_DELIVERY_PROD_TOKEN: ScoutPasswordSchema,
});

const scoutCredentials = [
  ["SUPPORT_SCOUT_WEB_BETA_TOKEN", "scout-web", "beta"],
  ["SUPPORT_SCOUT_WEB_PROD_TOKEN", "scout-web", "prod"],
  ["SUPPORT_SCOUT_DISCORD_BETA_TOKEN", "scout-discord", "beta"],
  ["SUPPORT_SCOUT_DISCORD_PROD_TOKEN", "scout-discord", "prod"],
  ["SUPPORT_SCOUT_DELIVERY_BETA_TOKEN", "scout-delivery", "beta"],
  ["SUPPORT_SCOUT_DELIVERY_PROD_TOKEN", "scout-delivery", "prod"],
] as const;

export function scoutMachineCredentials(
  config: z.output<typeof ScoutCredentialSchema>,
) {
  return scoutCredentials.flatMap(([key, channel, environment]) => {
    const token = config[key];
    if (token === undefined) return [];
    const scopes =
      channel === "scout-delivery"
        ? [
            scoutDeliveryScope(environment),
            scoutAttachmentWorkerScope(environment),
            scoutNotificationWorkerScope(environment),
          ]
        : [adapterScope({ product: "scout", environment, channel })];
    return [{ id: `${channel}-${environment}`, token, scopes }];
  });
}
