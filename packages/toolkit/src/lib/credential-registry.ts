import { LLM_GATEWAY_CREDENTIALS } from "#lib/llm/credential-specs.ts";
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
export const HOMELAB_VAULT_REF = "op://v64ocnykdqju4ui6j6pua56xw4";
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
const HOMEASSISTANT_ITEM = "42fn7x3zaemfenz35en27thw5u";
const STORM_DISCORD_ITEM = "yqp25gif2grm5gkg6l44e6vmxy";
const FLAGS_ITEM = "flags-auth";
const CI_TURBO_CACHE_ITEM = "Woodpecker Turbo Cache Credentials";
const CI_GRADLE_CACHE_ITEM = "mgrgtspxfe4yomgfj47bzglwme";
const GRAFANA_API_TOKEN_ITEM = "Grafana API token";
// Title contains `/` ("Cloudflare API Token (cf CLI - read/write)"), which
// breaks op:// path parsing; keep the item ID until the item is renamed.
const CLOUDFLARE_CLI_OP_ITEM = "vp4l6tpe2cly6q4w5aremgvnbe";
const TEMPORAL_EXTERNAL_AUTH_ITEM = "temporal-external-auth";

function opCred(description: string, ref: string): CredentialSpec {
  return { description, source: { kind: "op", ref } };
}

function keychainCred(description: string, service: string): CredentialSpec {
  return { description, source: { kind: "keychain", service } };
}

export const CREDENTIAL_REGISTRY: Record<string, CredentialSpec> = {
  MC_BRIDGE_TOKEN: opCred(
    "Authenticated Minecraft operator bridge",
    LIVE_TOKEN_OP_REF,
  ),
  DELIVERY_SITE_ACTIVATOR_ACCESS_KEY_ID: opCred(
    "Delivery static-site activator access key",
    `${HOMELAB_VAULT_REF}/${DELIVERY_SITE_ACTIVATOR_ITEM}/DELIVERY_SITE_ACTIVATOR_ACCESS_KEY_ID`,
  ),
  DELIVERY_SITE_ACTIVATOR_SECRET_ACCESS_KEY: opCred(
    "Delivery static-site activator secret key",
    `${HOMELAB_VAULT_REF}/${DELIVERY_SITE_ACTIVATOR_ITEM}/DELIVERY_SITE_ACTIVATOR_SECRET_ACCESS_KEY`,
  ),
  CLOUDFLARE_API_TOKEN: opCred(
    "Delivery six-zone cache-purge token",
    `${HOMELAB_VAULT_REF}/${DELIVERY_CACHE_PURGE_ITEM}/credential`,
  ),
  DELIVERY_PUBLISHER_TOKEN: opCred(
    "Delivery publisher token for immutable licensed archive descriptors",
    `${HOMELAB_VAULT_REF}/${DELIVERY_SERVICE_ITEM}/DELIVERY_PUBLISHER_TOKEN`,
  ),
  DELIVERY_EXECUTOR_TOKEN: opCred(
    "Delivery scoped executor token for independent recovery proof completion",
    `${HOMELAB_VAULT_REF}/${DELIVERY_SERVICE_ITEM}/DELIVERY_EXECUTOR_TOKEN`,
  ),
  DELIVERY_ATTEST_TOKEN: opCred(
    "Delivery operator attestation token (attest scope only; never an executor credential)",
    `${HOMELAB_VAULT_REF}/${DELIVERY_SERVICE_ITEM}/DELIVERY_ATTEST_TOKEN`,
  ),
  DELIVERY_API_TOKEN: opCred(
    "Delivery machine API token (cannot approve production releases)",
    `${HOMELAB_VAULT_REF}/${DELIVERY_SERVICE_ITEM}/DELIVERY_ADMIN_TOKEN`,
  ),
  SCOUT_OPERATIONS_TOKEN_BETA: opCred(
    "Scout beta operations machine token (acts as its Git-bound operator)",
    `${HOMELAB_VAULT_REF}/${SCOUT_BETA_ITEM}/SCOUT_OPERATIONS_TOKEN`,
  ),
  SCOUT_OPERATIONS_TOKEN_PROD: opCred(
    "Scout production operations machine token (acts as its Git-bound operator)",
    `${HOMELAB_VAULT_REF}/${SCOUT_PROD_ITEM}/SCOUT_OPERATIONS_TOKEN`,
  ),
  RIOT_API_KEY: opCred(
    "Riot Games API key for Scout",
    `${HOMELAB_VAULT_REF}/${SCOUT_BETA_ITEM}/RIOT_API_KEY`,
  ),
  FLAGS_MACHINE_TOKEN: opCred(
    "Flags service machine operator token",
    `${HOMELAB_VAULT_REF}/${FLAGS_ITEM}/FLAGS_MACHINE_TOKEN`,
  ),
  EXPERIMENTS_MACHINE_TOKEN: opCred(
    "Experiments service machine token for Toolkit",
    `${HOMELAB_VAULT_REF}/experiments-auth/EXPERIMENTS_MACHINE_TOKEN`,
  ),
  SUPPORT_AGENT_TOKEN: opCred(
    "Support service agent credential for Toolkit",
    `${HOMELAB_VAULT_REF}/support-toolkit/password`,
  ),
  BROWSER_DEVICE_TOKEN: opCred(
    "First-party browser service device heartbeat token for workstation reporting in Hub /browsers",
    `${HOMELAB_VAULT_REF}/browser/BROWSER_TOKEN_DEVICE`,
  ),
  ...LLM_GATEWAY_CREDENTIALS,
  ...PINTEREST_CREDENTIALS,
  GRAFANA_API_KEY: opCred(
    "Grafana API key",
    `${HOMELAB_VAULT_REF}/${GRAFANA_API_TOKEN_ITEM}/password`,
  ),
  CF_API_TOKEN: opCred(
    "Cloudflare API token",
    `${HOMELAB_VAULT_REF}/${CLOUDFLARE_CLI_OP_ITEM}/credential`,
  ),
  ARGOCD_AUTH_TOKEN: opCred(
    "ArgoCD read-only workstation API token (minted by the argocd OpenTofu stack)",
    `${HOMELAB_VAULT_REF}/argocd-workstation-token/tokens/ARGOCD_AUTH_TOKEN`,
  ),
  ARGOCD_OPERATOR_RUN_TOKEN: keychainCred(
    "ArgoCD operator-run release token enrolled on this workstation",
    "monorepo-workstation-argocd-operator-run-token",
  ),
  DELIVERY_PLATFORM_ARGOCD_TOKEN: opCred(
    "ArgoCD delivery-platform API token for owned dispatch barrier patches (minted by the argocd OpenTofu stack)",
    `${HOMELAB_VAULT_REF}/delivery-argocd-platform-token/tokens/ARGOCD_TOKEN`,
  ),
  DISCORD_USER_TOKEN: keychainCred(
    "Discord user token",
    "monorepo-workstation-discord-user-token",
  ),
  DISCORD_BOT_TOKEN: keychainCred(
    "Discord bot token",
    "monorepo-workstation-discord-bot-token",
  ),
  // The tokens of `NAMED_IDENTITIES` in `discord/identity.ts`.
  DISCORD_STORM_BOT_TOKEN: opCred(
    "The Storm's Discord bot token (toolkit discord --as storm)",
    `${HOMELAB_VAULT_REF}/${STORM_DISCORD_ITEM}/DISCORD_BOT_TOKEN`,
  ),
  DISCORD_ME_USER_TOKEN: keychainCred(
    "Jerred's own Discord user token (toolkit discord --as me)",
    "monorepo-workstation-discord-me-user-token",
  ),
  HERDR_NAMING_LLM_GATEWAY_API_KEY: keychainCred(
    "Gateway virtual key for Herdr worktree and session naming",
    "monorepo-workstation-herdr-naming-llm-gateway-key",
  ),
  KUBE_CERTIFICATE_AUTHORITY_DATA: opCred(
    "Kubernetes cluster CA certificate (base64 PEM)",
    `${HOMELAB_ADMIN_VAULT_REF}/${KUBECONFIG_ITEM_ID}/certificate-authority-data`,
  ),
  KUBE_CLIENT_CERTIFICATE_DATA: opCred(
    "Kubernetes admin client certificate (base64 PEM)",
    `${HOMELAB_ADMIN_VAULT_REF}/${KUBECONFIG_ITEM_ID}/client-certificate-data`,
  ),
  KUBE_CLIENT_KEY_DATA: opCred(
    "Kubernetes admin client key (base64 PEM)",
    `${HOMELAB_ADMIN_VAULT_REF}/${KUBECONFIG_ITEM_ID}/client-key-data`,
  ),
  TALOS_CA: opCred(
    "Talos API CA certificate (base64 PEM)",
    `${HOMELAB_VAULT_REF}/${TALOSCONFIG_ITEM}/ca`,
  ),
  TALOS_CRT: opCred(
    "Talos os:admin client certificate (base64 PEM)",
    `${HOMELAB_VAULT_REF}/${TALOSCONFIG_ITEM}/crt`,
  ),
  TALOS_KEY: opCred(
    "Talos os:admin client key (base64 PEM)",
    `${HOMELAB_VAULT_REF}/${TALOSCONFIG_ITEM}/key`,
  ),
  SEAWEEDFS_S3_ACCESS_KEY_ID: opCred(
    "SeaweedFS S3 admin access key (aws profile seaweedfs)",
    `${HOMELAB_VAULT_REF}/${SEAWEEDFS_S3_ITEM}/SEAWEEDFS_ACCESS_KEY_ID`,
  ),
  SEAWEEDFS_S3_SECRET_ACCESS_KEY: opCred(
    "SeaweedFS S3 admin secret key (aws profile seaweedfs)",
    `${HOMELAB_VAULT_REF}/${SEAWEEDFS_S3_ITEM}/SEAWEEDFS_SECRET_ACCESS_KEY`,
  ),
  B2_VELERO_ACCESS_KEY_ID: opCred(
    "Backblaze B2 Velero bucket key ID (aws profile b2-velero)",
    `${HOMELAB_VAULT_REF}/${BACKBLAZE_VELERO_ITEM}/B2_ACCESS_KEY_ID`,
  ),
  B2_VELERO_SECRET_ACCESS_KEY: opCred(
    "Backblaze B2 Velero bucket secret (aws profile b2-velero)",
    `${HOMELAB_VAULT_REF}/${BACKBLAZE_VELERO_ITEM}/B2_SECRET_ACCESS_KEY`,
  ),
  B2_POSTGRES_WAL_ACCESS_KEY_ID: opCred(
    "Backblaze B2 Postgres WAL bucket key ID (aws profile b2-postgres-wal)",
    `${HOMELAB_VAULT_REF}/${BACKBLAZE_POSTGRES_WAL_ITEM}/B2_ACCESS_KEY_ID`,
  ),
  B2_POSTGRES_WAL_SECRET_ACCESS_KEY: opCred(
    "Backblaze B2 Postgres WAL bucket secret (aws profile b2-postgres-wal)",
    `${HOMELAB_VAULT_REF}/${BACKBLAZE_POSTGRES_WAL_ITEM}/B2_SECRET_ACCESS_KEY`,
  ),
  B2_SEAWEEDFS_BACKUPS_ACCESS_KEY_ID: opCred(
    "Backblaze B2 SeaweedFS backup bucket key ID (aws profile b2-seaweedfs-backups)",
    `${HOMELAB_VAULT_REF}/${BACKBLAZE_SEAWEEDFS_BACKUPS_ITEM}/B2_ACCESS_KEY_ID`,
  ),
  B2_SEAWEEDFS_BACKUPS_SECRET_ACCESS_KEY: opCred(
    "Backblaze B2 SeaweedFS backup bucket secret (aws profile b2-seaweedfs-backups)",
    `${HOMELAB_VAULT_REF}/${BACKBLAZE_SEAWEEDFS_BACKUPS_ITEM}/B2_SECRET_ACCESS_KEY`,
  ),
  CLOUDFLARE_R2_ACCESS_KEY_ID: opCred(
    "Cloudflare R2 personal-archives access key ID (aws profiles r2-archives, r2)",
    `${HOMELAB_VAULT_REF}/${CLOUDFLARE_R2_ARCHIVES_ITEM}/CLOUDFLARE_R2_ACCESS_KEY_ID`,
  ),
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: opCred(
    "Cloudflare R2 personal-archives secret access key (aws profiles r2-archives, r2)",
    `${HOMELAB_VAULT_REF}/${CLOUDFLARE_R2_ARCHIVES_ITEM}/CLOUDFLARE_R2_SECRET_ACCESS_KEY`,
  ),
  AGENTS_DEVICE_TOKEN: opCred(
    "Central Agent Registry device credential",
    `${HOMELAB_VAULT_REF}/agents/AGENTS_DEVICE_TOKEN`,
  ),
  BRIM_DEVICE_TOKEN: keychainCred(
    "Legacy fallback device credential for the Central Agent Registry",
    "monorepo-brim-device-token",
  ),
  ...AGENT_SHARE_CREDENTIALS,
  WOODPECKER_TOKEN: opCred(
    "Woodpecker CI API token",
    `${HOMELAB_VAULT_REF}/${WOODPECKER_ITEM}/WOODPECKER_API_TOKEN`,
  ),
  TEMPORAL_API_KEY: opCred(
    "Temporal external API key",
    `${HOMELAB_VAULT_REF}/${TEMPORAL_EXTERNAL_AUTH_ITEM}/api-token`,
  ),
  HA_TOKEN: opCred(
    "Home Assistant long-lived API access token",
    `${HOMELAB_VAULT_REF}/${HOMEASSISTANT_ITEM}/HOMEASSISTANT_TOKEN`,
  ),
  GSC_SERVICE_ACCOUNT_JSON: opCred(
    "Google Search Console read-only service account JSON key (minted by the google OpenTofu stack)",
    `${HOMELAB_VAULT_REF}/toolkit-google-web-insights/credentials/GSC_SERVICE_ACCOUNT_JSON`,
  ),
  GOOGLE_WEB_INSIGHTS_API_KEY: opCred(
    "Restricted GCP API key for PageSpeed Insights and CrUX APIs (minted by the google OpenTofu stack)",
    `${HOMELAB_VAULT_REF}/toolkit-google-web-insights/credentials/GOOGLE_WEB_INSIGHTS_API_KEY`,
  ),
  BING_WEBMASTER_API_KEY: opCred(
    "Bing Webmaster Tools API key",
    `${HOMELAB_VAULT_REF}/toolkit-bing-webmaster/credentials/BING_WEBMASTER_API_KEY`,
  ),
  INDEXNOW_KEY: opCred(
    "IndexNow site verification key",
    `${HOMELAB_VAULT_REF}/toolkit-bing-webmaster/credentials/INDEXNOW_KEY`,
  ),
  STORM_FORUM_API_KEY: opCred(
    "XenForo user API key for The Storm's forum (node:read, thread:read, thread:write)",
    `${HOMELAB_VAULT_REF}/storm-forum-api/STORM_FORUM_API_KEY`,
  ),
  TURBO_TOKEN: opCred(
    "Homelab ci-cache Turborepo remote cache bearer token",
    `${HOMELAB_VAULT_REF}/${CI_TURBO_CACHE_ITEM}/TURBO_TOKEN`,
  ),
  GRADLE_BUILD_CACHE_READER: opCred(
    "Read-only Storm Gradle cache access for developer builds",
    `${HOMELAB_VAULT_REF}/${CI_GRADLE_CACHE_ITEM}/GRADLE_BUILD_CACHE_READ_PASSWORD`,
  ),
  TURBO_REMOTE_CACHE_SIGNATURE_KEY: opCred(
    "Homelab ci-cache Turborepo trusted artifact HMAC-SHA256 signing key",
    `${HOMELAB_VAULT_REF}/${CI_TURBO_CACHE_ITEM}/TURBO_REMOTE_CACHE_SIGNATURE_KEY_TRUSTED`,
  ),
};
