import os from "node:os";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";
import { PINTEREST_CREDENTIALS } from "#lib/pinterest/credential-specs.ts";
import { AGENT_SHARE_CREDENTIALS } from "#lib/s3/credential-specs.ts";
import { LIVE_TOKEN_OP_REF } from "@shepherdjerred/mc-harness/protocol/live.ts";

/**
 * Every credential toolkit can broker, by the variable name it is exposed as.
 * Each entry names exactly one backend; `credentials.ts` resolves them.
 */

export type CredentialSource =
  | { readonly kind: "keychain"; readonly service: string }
  | { readonly kind: "op"; readonly ref: string }
  // Non-secret bootstrap a credential needs beside it (an endpoint, this
  // machine's id), derived locally so `run --env` can hand over a complete set.
  | { readonly kind: "value"; readonly resolve: () => string };

export type CredentialSpec = {
  readonly description: string;
  readonly source: CredentialSource;
};

export const PRIVATE_VAULT_REF = "op://63lcesgoblzbpkdr4koye66rei";
const HOMELAB_VAULT_REF = "op://v64ocnykdqju4ui6j6pua56xw4";
const HOMELAB_ADMIN_VAULT_REF = "op://yx6je6mgj2oiss6z5bm42h3cxy";
const KUBECONFIG_ITEM_ID = "qbowip7zr7cggo5p5tam7g6rxe";
const TALOSCONFIG_ITEM = "talosconfig";
const SEAWEEDFS_S3_ITEM = "seaweedfs-s3-credentials";
const BACKBLAZE_VELERO_ITEM = "backblaze-velero";
const BACKBLAZE_POSTGRES_WAL_ITEM = "backblaze-postgres-wal";
const BACKBLAZE_SEAWEEDFS_BACKUPS_ITEM = "backblaze-seaweedfs-backups";
const CLOUDFLARE_R2_ARCHIVES_ITEM = "r2-personal-archives";
const WOODPECKER_ITEM = "Woodpecker Server";
const DELIVERY_SERVICE_ITEM = "delivery-service-credentials";
const DELIVERY_SITE_ACTIVATOR_ITEM = "delivery-static-activator-credentials";
const DELIVERY_CACHE_PURGE_ITEM = "delivery-static-cache-purge";
const SCOUT_BETA_ITEM = "Scout for LoL Beta";
const SCOUT_PROD_ITEM = "Scout for LoL Prod";
const FLAGS_ITEM = "flags-auth";
const CI_TURBO_CACHE_ITEM = "Woodpecker Turbo Cache Credentials";
const GRAFANA_API_TOKEN_ITEM = "Grafana API token";
// Title contains `/` ("Cloudflare API Token (cf CLI - read/write)"), which
// breaks op:// path parsing; keep the item ID until the item is renamed.
const CLOUDFLARE_CLI_OP_ITEM = "vp4l6tpe2cly6q4w5aremgvnbe";
const TEMPORAL_EXTERNAL_AUTH_ITEM = "temporal-external-auth";
const LLM_GATEWAY_ITEM_ID = "7kw3hhk64c5dwsmzgb2yf6usbi";
const PROMOTION_OPENAI_ITEM_ID = "mjgnqqh37jxyzseqrddde2jgaq";
const DEVELOPER_LLM_GATEWAY_ITEM = "developer-llm-gateway";
/** The `llm-gateway` reverse proxy as tailnet devices reach it. */
export const LLM_GATEWAY_TAILNET_URL =
  "https://llm-gateway.tailnet-1a49.ts.net";

export const CREDENTIAL_REGISTRY: Record<string, CredentialSpec> = {
  MC_BRIDGE_TOKEN: {
    description: "Authenticated Minecraft operator bridge",
    source: { kind: "op", ref: LIVE_TOKEN_OP_REF },
  },
  DELIVERY_SITE_ACTIVATOR_ACCESS_KEY_ID: {
    description: "Delivery static-site activator access key",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${DELIVERY_SITE_ACTIVATOR_ITEM}/DELIVERY_SITE_ACTIVATOR_ACCESS_KEY_ID`,
    },
  },
  DELIVERY_SITE_ACTIVATOR_SECRET_ACCESS_KEY: {
    description: "Delivery static-site activator secret key",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${DELIVERY_SITE_ACTIVATOR_ITEM}/DELIVERY_SITE_ACTIVATOR_SECRET_ACCESS_KEY`,
    },
  },
  CLOUDFLARE_API_TOKEN: {
    description: "Delivery six-zone cache-purge token",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${DELIVERY_CACHE_PURGE_ITEM}/credential`,
    },
  },
  DELIVERY_PUBLISHER_TOKEN: {
    description:
      "Delivery publisher token for immutable licensed archive descriptors",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${DELIVERY_SERVICE_ITEM}/DELIVERY_PUBLISHER_TOKEN`,
    },
  },
  DELIVERY_EXECUTOR_TOKEN: {
    description:
      "Delivery scoped executor token for independent recovery proof completion",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${DELIVERY_SERVICE_ITEM}/DELIVERY_EXECUTOR_TOKEN`,
    },
  },
  DELIVERY_ATTEST_TOKEN: {
    description:
      "Delivery operator attestation token (attest scope only; never an executor credential)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${DELIVERY_SERVICE_ITEM}/DELIVERY_ATTEST_TOKEN`,
    },
  },
  DELIVERY_API_TOKEN: {
    description:
      "Delivery machine API token (cannot approve production releases)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${DELIVERY_SERVICE_ITEM}/DELIVERY_ADMIN_TOKEN`,
    },
  },
  SCOUT_OPERATIONS_TOKEN_BETA: {
    description:
      "Scout beta operations machine token (acts as its Git-bound operator)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${SCOUT_BETA_ITEM}/SCOUT_OPERATIONS_TOKEN`,
    },
  },
  SCOUT_OPERATIONS_TOKEN_PROD: {
    description:
      "Scout production operations machine token (acts as its Git-bound operator)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${SCOUT_PROD_ITEM}/SCOUT_OPERATIONS_TOKEN`,
    },
  },
  RIOT_API_KEY: {
    description: "Riot Games API key for Scout",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${SCOUT_BETA_ITEM}/RIOT_API_KEY`,
    },
  },
  FLAGS_MACHINE_TOKEN: {
    description: "Flags service machine operator token",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${FLAGS_ITEM}/FLAGS_MACHINE_TOKEN`,
    },
  },
  EXPERIMENTS_MACHINE_TOKEN: {
    description: "Experiments service machine token for Toolkit",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/experiments-auth/EXPERIMENTS_MACHINE_TOKEN`,
    },
  },
  LLM_GATEWAY_ADMIN_TOKEN: {
    description: "llm-gateway admin bearer token",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${LLM_GATEWAY_ITEM_ID}/ADMIN_TOKEN`,
    },
  },
  ...PINTEREST_CREDENTIALS,
  GRAFANA_API_KEY: {
    description: "Grafana API key",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${GRAFANA_API_TOKEN_ITEM}/password`,
    },
  },
  CF_API_TOKEN: {
    description: "Cloudflare API token",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${CLOUDFLARE_CLI_OP_ITEM}/credential`,
    },
  },
  ARGOCD_AUTH_TOKEN: {
    description:
      "ArgoCD read-only workstation API token (minted by the argocd OpenTofu stack)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/argocd-workstation-token/tokens/ARGOCD_AUTH_TOKEN`,
    },
  },
  DELIVERY_PLATFORM_ARGOCD_TOKEN: {
    description:
      "ArgoCD delivery-platform API token for owned dispatch barrier patches (minted by the argocd OpenTofu stack)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/delivery-argocd-platform-token/tokens/ARGOCD_TOKEN`,
    },
  },
  DISCORD_USER_TOKEN: {
    description: "Discord user token",
    source: {
      kind: "keychain",
      service: "monorepo-workstation-discord-user-token",
    },
  },
  DISCORD_BOT_TOKEN: {
    description: "Discord bot token",
    source: {
      kind: "keychain",
      service: "monorepo-workstation-discord-bot-token",
    },
  },
  LLM_GATEWAY_API_KEY: {
    description:
      "llm-gateway developer virtual key for local tools (monarch, mc-harness, pr-fleet-controller, scripts)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${DEVELOPER_LLM_GATEWAY_ITEM}/LLM_GATEWAY_API_KEY`,
    },
  },
  LLM_GATEWAY_URL: {
    description: "llm-gateway reverse proxy URL on the tailnet (not a secret)",
    source: { kind: "value", resolve: () => LLM_GATEWAY_TAILNET_URL },
  },
  LLM_GATEWAY_HOST: {
    description:
      "This machine's id, sent to llm-gateway as X-LLM-Host (not a secret)",
    source: { kind: "value", resolve: () => normalizeMachineId(os.hostname()) },
  },
  HERDR_NAMING_OPENAI_API_KEY: {
    description: "OpenAI API key for Herdr worktree and session naming",
    source: {
      kind: "keychain",
      service: "monorepo-workstation-herdr-naming-openai-key",
    },
  },
  OPENAI_API_KEY: {
    description:
      "OpenAI API key for promotion Decisions evals and local previews",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${PROMOTION_OPENAI_ITEM_ID}/OPENAI_API_KEY`,
    },
  },
  KUBE_CERTIFICATE_AUTHORITY_DATA: {
    description: "Kubernetes cluster CA certificate (base64 PEM)",
    source: {
      kind: "op",
      ref: `${HOMELAB_ADMIN_VAULT_REF}/${KUBECONFIG_ITEM_ID}/certificate-authority-data`,
    },
  },
  KUBE_CLIENT_CERTIFICATE_DATA: {
    description: "Kubernetes admin client certificate (base64 PEM)",
    source: {
      kind: "op",
      ref: `${HOMELAB_ADMIN_VAULT_REF}/${KUBECONFIG_ITEM_ID}/client-certificate-data`,
    },
  },
  KUBE_CLIENT_KEY_DATA: {
    description: "Kubernetes admin client key (base64 PEM)",
    source: {
      kind: "op",
      ref: `${HOMELAB_ADMIN_VAULT_REF}/${KUBECONFIG_ITEM_ID}/client-key-data`,
    },
  },
  TALOS_CA: {
    description: "Talos API CA certificate (base64 PEM)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${TALOSCONFIG_ITEM}/ca`,
    },
  },
  TALOS_CRT: {
    description: "Talos os:admin client certificate (base64 PEM)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${TALOSCONFIG_ITEM}/crt`,
    },
  },
  TALOS_KEY: {
    description: "Talos os:admin client key (base64 PEM)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${TALOSCONFIG_ITEM}/key`,
    },
  },
  SEAWEEDFS_S3_ACCESS_KEY_ID: {
    description: "SeaweedFS S3 admin access key (aws profile seaweedfs)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${SEAWEEDFS_S3_ITEM}/SEAWEEDFS_ACCESS_KEY_ID`,
    },
  },
  SEAWEEDFS_S3_SECRET_ACCESS_KEY: {
    description: "SeaweedFS S3 admin secret key (aws profile seaweedfs)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${SEAWEEDFS_S3_ITEM}/SEAWEEDFS_SECRET_ACCESS_KEY`,
    },
  },
  B2_VELERO_ACCESS_KEY_ID: {
    description: "Backblaze B2 Velero bucket key ID (aws profile b2-velero)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${BACKBLAZE_VELERO_ITEM}/B2_ACCESS_KEY_ID`,
    },
  },
  B2_VELERO_SECRET_ACCESS_KEY: {
    description: "Backblaze B2 Velero bucket secret (aws profile b2-velero)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${BACKBLAZE_VELERO_ITEM}/B2_SECRET_ACCESS_KEY`,
    },
  },
  B2_POSTGRES_WAL_ACCESS_KEY_ID: {
    description:
      "Backblaze B2 Postgres WAL bucket key ID (aws profile b2-postgres-wal)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${BACKBLAZE_POSTGRES_WAL_ITEM}/B2_ACCESS_KEY_ID`,
    },
  },
  B2_POSTGRES_WAL_SECRET_ACCESS_KEY: {
    description:
      "Backblaze B2 Postgres WAL bucket secret (aws profile b2-postgres-wal)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${BACKBLAZE_POSTGRES_WAL_ITEM}/B2_SECRET_ACCESS_KEY`,
    },
  },
  B2_SEAWEEDFS_BACKUPS_ACCESS_KEY_ID: {
    description:
      "Backblaze B2 SeaweedFS backup bucket key ID (aws profile b2-seaweedfs-backups)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${BACKBLAZE_SEAWEEDFS_BACKUPS_ITEM}/B2_ACCESS_KEY_ID`,
    },
  },
  B2_SEAWEEDFS_BACKUPS_SECRET_ACCESS_KEY: {
    description:
      "Backblaze B2 SeaweedFS backup bucket secret (aws profile b2-seaweedfs-backups)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${BACKBLAZE_SEAWEEDFS_BACKUPS_ITEM}/B2_SECRET_ACCESS_KEY`,
    },
  },
  CLOUDFLARE_R2_ACCESS_KEY_ID: {
    description:
      "Cloudflare R2 personal-archives access key ID (aws profiles r2-archives, r2)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${CLOUDFLARE_R2_ARCHIVES_ITEM}/CLOUDFLARE_R2_ACCESS_KEY_ID`,
    },
  },
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: {
    description:
      "Cloudflare R2 personal-archives secret access key (aws profiles r2-archives, r2)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${CLOUDFLARE_R2_ARCHIVES_ITEM}/CLOUDFLARE_R2_SECRET_ACCESS_KEY`,
    },
  },
  AGENTS_DEVICE_TOKEN: {
    description: "Central Agent Registry device credential",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/agents/AGENTS_DEVICE_TOKEN`,
    },
  },
  BRIM_DEVICE_TOKEN: {
    description:
      "Legacy fallback device credential for the Central Agent Registry",
    source: { kind: "keychain", service: "monorepo-brim-device-token" },
  },
  ...AGENT_SHARE_CREDENTIALS,
  WOODPECKER_TOKEN: {
    description: "Woodpecker CI API token",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${WOODPECKER_ITEM}/WOODPECKER_API_TOKEN`,
    },
  },
  TEMPORAL_API_KEY: {
    description: "Temporal external API key",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${TEMPORAL_EXTERNAL_AUTH_ITEM}/api-token`,
    },
  },
  GSC_SERVICE_ACCOUNT_JSON: {
    description:
      "Google Search Console read-only service account JSON key (minted by the google OpenTofu stack)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/toolkit-google-web-insights/credentials/GSC_SERVICE_ACCOUNT_JSON`,
    },
  },
  GOOGLE_WEB_INSIGHTS_API_KEY: {
    description:
      "Restricted GCP API key for PageSpeed Insights and CrUX APIs (minted by the google OpenTofu stack)",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/toolkit-google-web-insights/credentials/GOOGLE_WEB_INSIGHTS_API_KEY`,
    },
  },
  BING_WEBMASTER_API_KEY: {
    description: "Bing Webmaster Tools API key",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/toolkit-bing-webmaster/credentials/BING_WEBMASTER_API_KEY`,
    },
  },
  INDEXNOW_KEY: {
    description: "IndexNow site verification key",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/toolkit-bing-webmaster/credentials/INDEXNOW_KEY`,
    },
  },
  TURBO_TOKEN: {
    description: "Homelab ci-cache Turborepo remote cache bearer token",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${CI_TURBO_CACHE_ITEM}/TURBO_TOKEN`,
    },
  },
  TURBO_REMOTE_CACHE_SIGNATURE_KEY: {
    description:
      "Homelab ci-cache Turborepo trusted artifact HMAC-SHA256 signing key",
    source: {
      kind: "op",
      ref: `${HOMELAB_VAULT_REF}/${CI_TURBO_CACHE_ITEM}/TURBO_REMOTE_CACHE_SIGNATURE_KEY_TRUSTED`,
    },
  },
};
