import {
  tofuStackPolicy,
  TofuStackSchema,
} from "@shepherdjerred/ops-model/platform-policy.ts";
import {
  STACK_MANIFEST,
  STATE_CREDENTIALS,
} from "#scripts/tofu/tofu-stack-manifest.ts";

export const ANTHROPIC_FEDERATION_ADMIN_SERVICE_ACCOUNT =
  "delivery-anthropic-federation-admin";
export const ANTHROPIC_FEDERATION_ADMIN_TOKEN_DIR =
  "/var/run/secrets/anthropic-federation-admin";
export const ANTHROPIC_FEDERATION_ADMIN_TOKEN_PATH = `${ANTHROPIC_FEDERATION_ADMIN_TOKEN_DIR}/token`;
export const ANTHROPIC_FEDERATION_AUDIENCE = "https://api.anthropic.com";
export const ANTHROPIC_FEDERATION_ADMIN_TOKEN_EXPIRATION_SECONDS = 600;

export type DeliveryPlatformGrant = {
  env: string;
  secret: string;
  key: string;
};
/** Only platform Jobs receive these source-owned provider capabilities. */
export const DELIVERY_PLATFORM_ITEMS = {
  "delivery-platform-api": { itemId: "g6xiqdecqhclbc5fiijzj45nrq" },
  "delivery-plan-encryption": { itemId: "ht456xpr7y3p2sbdfx64zvyv3u" },
  // SeaweedFS identity delivery-archive-reader: Read:delivery-artifacts/tofu/* only.
  "delivery-archive-reader": { itemId: "54p6psg7g6xdtxu3yso5kkifua" },
  "ci-seaweedfs-credentials": { itemId: "eyfsbfkxojth6ymr65l47yyfxy" },
  "ci-tailscale-credentials": { itemId: "eoqdhvwgu7rjfqe6dknexihitu" },
  "ci-github-credentials": { itemId: "34gzcrhwdm34lpadyly3rcsu44" },
  "ci-cloudflare-credentials": { itemId: "djl2blalora2unjogqnsadlokq" },
  "ci-arr-credentials": { itemId: "vkzv5jm2euzb7727x6uxdpwu5y" },
  "radarr-api-credentials": { itemId: "tvy75zdvgyajf57rvzywc7nqbu" },
  "sonarr-api-credentials": { itemId: "ou5byilomqmlx7askklqonyxfi" },
  "openai-tofu-credentials": { itemId: "jkqhgshctzikhed3vwgogtkmuy" },
  "anthropic-tofu-credentials": { itemId: "a3limlclcej76wmf3kftiqex4u" },
  // ANTHROPIC_ADMIN_API_KEY, TOFU_STATE_ENCRYPTION_PASSPHRASE, dedicated machine
  // OP_SERVICE_ACCOUNT_TOKEN, and the admin federation identifiers
  // (ANTHROPIC_ADMIN_ORGANIZATION_ID, ANTHROPIC_ADMIN_FEDERATION_RULE_ID,
  // ANTHROPIC_ADMIN_SERVICE_ACCOUNT_ID) isolated strictly to anthropic-federation.
  "anthropic-federation-tofu-credentials": {
    itemId: "mh4bog6tvxqe6izdn6bxfsjdty",
  },
  "discord-tofu-credentials": { itemId: "z2tt5eswusadzfsztg4uwr6vay" },
  "cloudflare-tokens-tofu-credentials": {
    itemId: "rzxdklctncniksfcywoypt3fs4",
  },
  // DOCKERHUB_USERNAME, the repository-scoped DOCKERHUB_MANAGEMENT_TOKEN PAT and
  // the stack's state passphrase; never the account login dockerhub-tokens needs.
  "dockerhub-tofu-credentials": { itemId: "w7ix43s3kakrjd5zjemaszm4v4" },
  // Retained for step 1 of Birmel's Discord stack retirement; remove after
  // `tofu-discord/prod` applies the `forget()` block.
  "discord-birmel-credentials": { itemId: "w5c27dzybxor3j6dzl7lub2soe" },
  "discord-starlight-beta-credentials": {
    itemId: "tdxe6cq7ozhv7cesfvnlkl5gh4",
  },
  "discord-starlight-prod-credentials": {
    itemId: "cmp6si6n5syhr4smxew3qfcmfi",
  },
  "discord-scout-beta-credentials": { itemId: "rtu44pohnp5ixdp2njuv5f6t2e" },
  "discord-scout-prod-credentials": { itemId: "pacrc4wfbtct4y3qazkvazop5a" },
  "discord-minecraft-tsmc-credentials": {
    itemId: "yqp25gif2grm5gkg6l44e6vmxy",
  },
} as const;
type Secret = keyof typeof DELIVERY_PLATFORM_ITEMS;
const providerSecrets: Readonly<Record<string, Secret>> = {
  seaweedfs: "ci-seaweedfs-credentials",
  tailscale: "ci-tailscale-credentials",
  arr: "ci-arr-credentials",
  github: "ci-github-credentials",
  cloudflare: "ci-cloudflare-credentials",
  openai: "openai-tofu-credentials",
  anthropic: "anthropic-tofu-credentials",
  "anthropic-federation": "anthropic-federation-tofu-credentials",
  discord: "discord-tofu-credentials",
  "cloudflare-tokens": "cloudflare-tokens-tofu-credentials",
  dockerhub: "dockerhub-tofu-credentials",
};
const discord: Readonly<Record<string, Secret>> = {
  // Retained for step 1 of Birmel's Discord stack retirement; remove after
  // `tofu-discord/prod` applies the `forget()` block.
  DISCORD_BIRMEL_BOT_TOKEN: "discord-birmel-credentials",
  DISCORD_STARLIGHT_BETA_BOT_TOKEN: "discord-starlight-beta-credentials",
  DISCORD_STARLIGHT_PROD_BOT_TOKEN: "discord-starlight-prod-credentials",
  DISCORD_SCOUT_BETA_BOT_TOKEN: "discord-scout-beta-credentials",
  DISCORD_SCOUT_PROD_BOT_TOKEN: "discord-scout-prod-credentials",
  DISCORD_MINECRAFT_BOT_TOKEN: "discord-minecraft-tsmc-credentials",
};

export function deliveryTofuGrants(rawStack: unknown): DeliveryPlatformGrant[] {
  const stack = TofuStackSchema.parse(rawStack);
  if (!["automatic", "reviewed-plan"].includes(tofuStackPolicy(stack).mode))
    throw new Error("OpenTofu stack has no Delivery provider grant");
  const secret = providerSecrets[stack];
  if (secret === undefined)
    throw new Error("Reviewed OpenTofu stack lacks its exact credential owner");
  const definition = STACK_MANIFEST[stack];
  const grants: DeliveryPlatformGrant[] = [
    ...STATE_CREDENTIALS.map(({ source }) => ({
      env: source,
      secret: "ci-seaweedfs-credentials",
      key: source,
    })),
    ...definition.credentials.map(({ source }) => ({
      env: source,
      secret:
        stack === "arr" && source === "RADARR_API_KEY"
          ? "radarr-api-credentials"
          : stack === "arr" && source === "SONARR_API_KEY"
            ? "sonarr-api-credentials"
            : secret,
      key: source,
    })),
    ...(definition.runnerCredentials ?? []).map((source) => ({
      env: source,
      secret,
      key: source,
    })),
    ...Object.values(definition.secretObject?.entries ?? {}).map((source) => {
      const owner = discord[source];
      if (owner === undefined)
        throw new Error(
          "Platform secret object lacks a reviewed original credential owner",
        );
      return {
        env: source,
        secret: owner,
        key:
          source === "DISCORD_MINECRAFT_BOT_TOKEN"
            ? "DISCORD_BOT_TOKEN"
            : "DISCORD_TOKEN",
      };
    }),
    {
      env: "DELIVERY_PLAN_ENCRYPTION_PASSPHRASE",
      secret: "delivery-plan-encryption",
      key: "DELIVERY_PLAN_ENCRYPTION_PASSPHRASE",
    },
  ];
  return [...new Map(grants.map((grant) => [grant.env, grant])).values()];
}
