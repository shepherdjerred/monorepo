import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";
import {
  adapterScope,
  agentScope,
  hubScope,
  type GitHubAdapterPurpose,
} from "./access.ts";
import {
  TsmcCredentialGrantSchema,
  tsmcHistoryScope,
  tsmcProdSurvival,
  tsmcProdSurvivalOperations,
} from "@shepherdjerred/ops-model/support/tsmc.ts";
import {
  AdapterScopeSchema,
  ProductSchema,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  ScoutCredentialSchema,
  scoutMachineCredentials,
} from "./config/scout-credentials.ts";

function emptyStringToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

const optionalToken = z.preprocess(
  emptyStringToUndefined,
  z.string().min(32).optional(),
);

export const BootstrapSchema = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(0).max(65_535).default(7486),
  SUPPORT_BSK_PORT: z.coerce.number().int().min(0).max(65_535).default(7491),
  DATABASE_URL: z.url(),
  SUPPORT_INGRESS_IDENTITY_DIR: z.string().min(1).optional(),
  SUPPORT_CODE_CHECKOUT_DIR: z.string().startsWith("/").optional(),
  SUPPORT_TRACKER_URL: z.httpUrl().optional(),
  SUPPORT_TRACKER_ISSUES_TOKEN: optionalToken,
  SUPPORT_BSK_PUBLIC_ORIGIN: z
    .httpUrl()
    .refine((value) => new URL(value).origin === value)
    .optional(),
  SUPPORT_AGENT_TOKEN: optionalToken,
  SUPPORT_HUB_TOKEN: optionalToken,
  SUPPORT_MEDIA_TOKEN: optionalToken,
  SUPPORT_STREAMBOT_TOKEN: optionalToken,
  SUPPORT_MODERATION_WORKER_TOKEN: optionalToken,
  SUPPORT_MODERATION_GATEWAY_KEY: optionalToken,
  SUPPORT_SCOUT_PROD_IMAGE_ORIGIN: z.httpUrl().optional(),
  SUPPORT_SCOUT_BETA_IMAGE_ORIGIN: z.httpUrl().optional(),
  SUPPORT_SCOUT_PROD_IMAGE_TOKEN: optionalToken,
  SUPPORT_SCOUT_BETA_IMAGE_TOKEN: optionalToken,
  SUPPORT_ADAPTER_CREDENTIALS: z.preprocess(
    emptyStringToUndefined,
    z.string().optional(),
  ),
  SUPPORT_GITHUB_INGEST_TOKEN: z.string().min(32).optional(),
  SUPPORT_GITHUB_DELIVERY_TOKEN: z.string().min(32).optional(),
  ...ScoutCredentialSchema.shape,
  [tsmcProdSurvival.credentialEnv.intake]: optionalToken,
  [tsmcProdSurvival.credentialEnv.import]: optionalToken,
  [tsmcProdSurvival.credentialEnv.erase]: optionalToken,
  [tsmcProdSurvival.credentialEnv.staff]: optionalToken,
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export function loadBootstrap(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Bootstrap {
  return BootstrapSchema.parse(env);
}

const adapterGrant = AdapterScopeSchema.refine(
  ({ channel }) => channel !== "github-issue",
  {
    message: "GitHub uses dedicated ingress and delivery credentials",
    path: ["channel"],
  },
);

const adapterCredentials = z.array(
  z
    .object({
      id: z.string().min(1),
      token: z.string().min(32),
      grants: z
        .array(
          z.union([
            TsmcCredentialGrantSchema,
            adapterGrant.refine(({ product }) => product !== "tsmc"),
          ]),
        )
        .min(1),
    })
    .refine(
      ({ grants }) =>
        grants.length === 1 ||
        !grants.some((grant) => grant.product === "tsmc"),
      "A TSMC credential grants exactly one operation, environment and server",
    ),
);

function gitHubCredential(
  purpose: GitHubAdapterPurpose,
  token: string | undefined,
) {
  return token === undefined
    ? []
    : [
        {
          id: `support-github-${purpose}`,
          token,
          scopes: [
            adapterScope(
              {
                product: "scout",
                environment: "prod",
                channel: "github-issue",
              },
              purpose,
            ),
          ],
        },
      ];
}

export function machineCredentials(config: Bootstrap) {
  const configured = config.SUPPORT_ADAPTER_CREDENTIALS;
  let adapters: z.infer<typeof adapterCredentials> = [];
  if (configured !== undefined) {
    try {
      adapters = adapterCredentials.parse(JSON.parse(configured));
    } catch {
      throw new Error("Invalid Support adapter credential configuration");
    }
  }
  if (config.SUPPORT_MEDIA_TOKEN !== undefined) {
    adapters.push({
      id: "media",
      token: config.SUPPORT_MEDIA_TOKEN,
      grants: [{ product: "media", environment: "prod", channel: "media" }],
    });
  }
  if (config.SUPPORT_STREAMBOT_TOKEN !== undefined) {
    adapters.push({
      id: "streambot",
      token: config.SUPPORT_STREAMBOT_TOKEN,
      grants: [
        {
          product: "streambot",
          environment: "prod",
          channel: "streambot-web",
        },
      ],
    });
  }
  for (const operation of tsmcProdSurvivalOperations) {
    const token = config[tsmcProdSurvival.credentialEnv[operation]];
    if (token !== undefined) {
      adapters.push({
        id: `tsmc-support-survival-prod-${operation}`,
        token,
        grants: [
          {
            product: "tsmc",
            channel: "minecraft",
            environment: tsmcProdSurvival.environment,
            server: tsmcProdSurvival.server,
            operation,
          },
        ],
      });
    }
  }
  return [
    ...scoutMachineCredentials(config),
    ...(config.SUPPORT_AGENT_TOKEN === undefined
      ? []
      : [
          {
            id: "support-toolkit",
            token: config.SUPPORT_AGENT_TOKEN,
            scopes: [
              agentScope,
              ...ProductSchema.options.map(
                (product) => `support:product:${product}`,
              ),
            ],
          },
        ]),
    ...(config.SUPPORT_HUB_TOKEN === undefined
      ? []
      : [
          {
            id: "support-hub",
            token: config.SUPPORT_HUB_TOKEN,
            scopes: [hubScope],
          },
        ]),
    ...gitHubCredential("ingest", config.SUPPORT_GITHUB_INGEST_TOKEN),
    ...gitHubCredential("delivery", config.SUPPORT_GITHUB_DELIVERY_TOKEN),
    ...(config.SUPPORT_MODERATION_WORKER_TOKEN === undefined
      ? []
      : [
          {
            id: "support-moderation-worker",
            token: config.SUPPORT_MODERATION_WORKER_TOKEN,
            scopes: ["support:moderation:drain"],
          },
        ]),
    ...adapters.map(({ id, token, grants }) => ({
      id,
      token,
      scopes: grants.map((grant) =>
        "operation" in grant
          ? tsmcHistoryScope(grant, grant.operation)
          : adapterScope(grant),
      ),
    })),
  ];
}

export function createBehaviorConfig() {
  const replies = "support-replies-enabled";
  const codeDrafts = "support-code-drafts-enabled";
  const moderation = "support-content-moderation-enabled";
  return defineConfig({
    sources: {
      flag: createFlagConfigSource({
        targetingKey: "support",
        kinds: {
          repliesEnabled: "boolean",
          codeDraftsEnabled: "boolean",
          moderationEnabled: "boolean",
        },
      }),
    },
    definition: {
      repliesEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        names: { flag: replies },
        default: managedBooleanDefault(replies),
      },
      codeDraftsEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        names: { flag: codeDrafts },
        default: managedBooleanDefault(codeDrafts),
      },
      moderationEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        names: { flag: moderation },
        default: managedBooleanDefault(moderation),
      },
    },
  });
}
