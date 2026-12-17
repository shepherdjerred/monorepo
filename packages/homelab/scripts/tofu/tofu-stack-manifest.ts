import type { PlatformStack } from "#scripts/platform-desired-state.ts";
import { TofuStackSchema } from "@shepherdjerred/ops-model/platform-policy.ts";
import type { TofuStack } from "@shepherdjerred/ops-model/platform-policy.ts";

export type CredentialMapping = {
  source: string;
  target: string;
};

export type StackDefinition = {
  credentials: readonly CredentialMapping[];
  /**
   * Repository files outside the stack directory that its configuration reads
   * at plan time through `file()` and friends. The archive producer freezes
   * exactly these next to the stack, and the external-file check fails on any
   * other reference that escapes the directory.
   */
  externalFiles: readonly string[];
  secretObject?: {
    target: string;
    entries: Readonly<Record<string, string>>;
  };
  platform?: PlatformStack;
  encrypted?: true;
  validationPassphraseVariable?: "state_passphrase";
  /** Repository-owned provider `source` in `provider-versions.json` (e.g. `"shepherdjerred/asuswrt"`). */
  localProvider?: string;
  operatorOnly?: true;
  /**
   * Non-child env vars the Delivery runner consumes before spawning OpenTofu
   * (e.g., federation admin identifiers for RFC 7523 JWT exchange). Granted by
   * Delivery to the Job pod, never forwarded to the `tofu` child process.
   */
  runnerCredentials?: readonly string[];
  /**
   * Credentials for `plan` alone when the caller holds the read-only
   * `tofu-reader` 1Password service account token (OP_SERVICE_ACCOUNT_TOKEN)
   * instead of OP_ACCOUNT desktop authentication. Apply always uses
   * `credentials`.
   */
  readOnlyPlanCredentials?: readonly CredentialMapping[];
};

export const STATE_CREDENTIALS: readonly CredentialMapping[] = [
  {
    source: "SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID",
    target: "AWS_ACCESS_KEY_ID",
  },
  {
    source: "SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY",
    target: "AWS_SECRET_ACCESS_KEY",
  },
];

export const STACK_MANIFEST: Readonly<Record<TofuStack, StackDefinition>> = {
  "application-secrets": {
    externalFiles: [],
    encrypted: true,
    operatorOnly: true,
    credentials: [
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  anthropic: {
    externalFiles: [],
    platform: "anthropic",
    encrypted: true,
    credentials: [
      {
        source: "ANTHROPIC_ADMIN_API_KEY",
        target: "ANTHROPIC_ADMIN_API_KEY",
      },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  // Staged for Delivery `reviewed-plan` (Phase 1 keeps `operator-only` in
  // `platform-policy.json` until the ServiceAccount, 1Password fields, and
  // Claude Console admin federation rule are live). When enabled, Delivery
  // Jobs mount a short-lived projected JWT from
  // `delivery-anthropic-federation-admin`, exchange it via RFC 7523 for an
  // in-memory `org:admin` `ANTHROPIC_AUTH_TOKEN` passed only to the `tofu`
  // child process, and write per-workload items with a dedicated machine
  // `OP_SERVICE_ACCOUNT_TOKEN`. Workspaces still take `ANTHROPIC_ADMIN_API_KEY`.
  "anthropic-federation": {
    externalFiles: [],
    platform: "anthropic-federation",
    encrypted: true,
    credentials: [
      {
        source: "ANTHROPIC_ADMIN_API_KEY",
        target: "ANTHROPIC_ADMIN_API_KEY",
      },
      {
        source: "OP_SERVICE_ACCOUNT_TOKEN",
        target: "OP_SERVICE_ACCOUNT_TOKEN",
      },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
    runnerCredentials: [
      "ANTHROPIC_ADMIN_ORGANIZATION_ID",
      "ANTHROPIC_ADMIN_FEDERATION_RULE_ID",
      "ANTHROPIC_ADMIN_SERVICE_ACCOUNT_ID",
    ],
  },
  // Operator-applied only (local Go provider backed by pinned asc CLI). Uses
  // the App Store Connect .p8 API key — zero 2FA, so read-only plans can run
  // unattended via 1Password service account.
  apple: {
    externalFiles: [],
    localProvider: "shepherdjerred/apple",
    encrypted: true,
    operatorOnly: true,
    credentials: [
      { source: "ASC_ISSUER_ID", target: "TF_VAR_asc_issuer_id" },
      { source: "ASC_KEY_ID", target: "TF_VAR_asc_key_id" },
      { source: "ASC_PRIVATE_KEY", target: "TF_VAR_asc_private_key" },
      {
        source: "OP_SERVICE_ACCOUNT_TOKEN",
        target: "OP_SERVICE_ACCOUNT_TOKEN",
      },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  // Operator-applied only. Uses an interactive 2FA Apple Account web session
  // cached by `asc web auth login` (plus optional CLOUDKIT_MANAGEMENT_TOKEN).
  "apple-portal": {
    externalFiles: [],
    localProvider: "shepherdjerred/apple",
    encrypted: true,
    operatorOnly: true,
    credentials: [
      { source: "ASC_WEB_APPLE_ID", target: "TF_VAR_apple_id" },
      {
        source: "XCODE_CLOUD_WEBHOOK_TOKEN",
        target: "TF_VAR_xcode_cloud_webhook_token",
      },
      {
        source: "OP_SERVICE_ACCOUNT_TOKEN",
        target: "OP_SERVICE_ACCOUNT_TOKEN",
      },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  // The tofu-argocd account's token, never the operator's own ARGOCD_AUTH_TOKEN:
  // that account can only read and issue tokens for the accounts this stack
  // mints. Operator-run until Delivery Jobs have a 1Password write path.
  argocd: {
    externalFiles: [],
    credentials: [
      { source: "TOFU_ARGOCD_AUTH_TOKEN", target: "TF_VAR_argocd_auth_token" },
      {
        source: "OP_SERVICE_ACCOUNT_TOKEN",
        target: "OP_SERVICE_ACCOUNT_TOKEN",
      },
    ],
  },
  arr: {
    externalFiles: [],
    credentials: [
      { source: "RADARR_API_KEY", target: "TF_VAR_radarr_api_key" },
      { source: "SONARR_API_KEY", target: "TF_VAR_sonarr_api_key" },
      { source: "PROWLARR_API_KEY", target: "TF_VAR_prowlarr_api_key" },
      {
        source: "QBITTORRENT_PASSWORD",
        target: "TF_VAR_qbittorrent_password",
      },
      { source: "PRIVATEHD_PASSWORD", target: "TF_VAR_privatehd_password" },
      { source: "PRIVATEHD_PID", target: "TF_VAR_privatehd_pid" },
      { source: "AVISTAZ_PASSWORD", target: "TF_VAR_avistaz_password" },
      { source: "AVISTAZ_PID", target: "TF_VAR_avistaz_pid" },
      { source: "ANIMEZ_PASSWORD", target: "TF_VAR_animez_password" },
      { source: "ANIMEZ_PID", target: "TF_VAR_animez_pid" },
    ],
  },
  backblaze: {
    externalFiles: [],
    operatorOnly: true,
    encrypted: true,
    credentials: [
      { source: "B2_APPLICATION_KEY_ID", target: "B2_APPLICATION_KEY_ID" },
      { source: "B2_APPLICATION_KEY", target: "B2_APPLICATION_KEY" },
      { source: "OP_ACCOUNT", target: "OP_ACCOUNT" },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
    // backblaze-plan.env: a restricted list/read B2 key, not the master key.
    readOnlyPlanCredentials: [
      { source: "B2_APPLICATION_KEY_ID", target: "B2_APPLICATION_KEY_ID" },
      { source: "B2_APPLICATION_KEY", target: "B2_APPLICATION_KEY" },
      {
        source: "OP_SERVICE_ACCOUNT_TOKEN",
        target: "OP_SERVICE_ACCOUNT_TOKEN",
      },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  asuswrt: {
    externalFiles: [],
    localProvider: "shepherdjerred/asuswrt",
    credentials: [
      { source: "ASUSWRT_USERNAME", target: "TF_VAR_asuswrt_username" },
      { source: "ASUSWRT_PASSWORD", target: "TF_VAR_asuswrt_password" },
    ],
  },
  cloudflare: {
    // The synthesized stack carries the domain registry and the platform
    // model inline.
    externalFiles: [],
    credentials: [
      {
        source: "CLOUDFLARE_ACCOUNT_ID",
        target: "TF_VAR_cloudflare_account_id",
      },
      { source: "CLOUDFLARE_API_TOKEN", target: "CLOUDFLARE_API_TOKEN" },
    ],
  },
  "cloudflare-tokens": {
    externalFiles: [],
    platform: "cloudflare-tokens",
    encrypted: true,
    credentials: [
      { source: "CLOUDFLARE_API_TOKEN", target: "CLOUDFLARE_API_TOKEN" },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  discord: {
    externalFiles: [],
    platform: "discord",
    encrypted: true,
    credentials: [
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
    secretObject: {
      target: "TF_VAR_discord_bot_tokens",
      entries: {
        // Retained for step 1 of Birmel's Discord stack retirement; remove after
        // `tofu-discord/prod` applies the `forget()` block.
        birmel: "DISCORD_BIRMEL_BOT_TOKEN",
        "starlight-beta": "DISCORD_STARLIGHT_BETA_BOT_TOKEN",
        "starlight-prod": "DISCORD_STARLIGHT_PROD_BOT_TOKEN",
        "scout-beta": "DISCORD_SCOUT_BETA_BOT_TOKEN",
        "scout-prod": "DISCORD_SCOUT_PROD_BOT_TOKEN",
        minecraft: "DISCORD_MINECRAFT_BOT_TOKEN",
      },
    },
  },
  github: {
    externalFiles: [],
    credentials: [
      { source: "TOFU_GITHUB_TOKEN", target: "TF_VAR_github_token" },
    ],
  },
  dockerhub: {
    // The synthesized stack carries the image registry inline.
    externalFiles: [],
    encrypted: true,
    credentials: [
      { source: "DOCKERHUB_USERNAME", target: "DOCKER_USERNAME" },
      { source: "DOCKERHUB_MANAGEMENT_TOKEN", target: "DOCKER_PASSWORD" },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  "dockerhub-tokens": {
    externalFiles: [],
    encrypted: true,
    operatorOnly: true,
    credentials: [
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  // Operator-applied only, authenticated by the operator's own Application
  // Default Credentials (found through HOME). Without a Google Cloud
  // organization only a user account can create projects, so there is no
  // bootstrap key CI could hold that would do this stack's job.
  google: {
    externalFiles: [],
    platform: "google",
    encrypted: true,
    credentials: [
      // Names the 1Password account whose desktop app authorizes the item writes.
      { source: "OP_ACCOUNT", target: "OP_ACCOUNT" },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
    // google-plan.env: the viewer-only tofu-plan-reader key, which the
    // provider prefers over any Application Default Credentials under HOME.
    readOnlyPlanCredentials: [
      { source: "GOOGLE_CREDENTIALS", target: "GOOGLE_CREDENTIALS" },
      {
        source: "OP_SERVICE_ACCOUNT_TOKEN",
        target: "OP_SERVICE_ACCOUNT_TOKEN",
      },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  openai: {
    externalFiles: [],
    platform: "openai",
    encrypted: true,
    credentials: [
      { source: "OPENAI_ADMIN_KEY", target: "OPENAI_ADMIN_KEY" },
      { source: "OPENAI_ADMIN_KEY", target: "OPENAI_API_KEY" },
      {
        source: "OPENAI_CERTIFICATE_VALUES_JSON",
        target: "TF_VAR_openai_certificate_values",
      },
      {
        source: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        target: "TF_VAR_tofu_state_encryption_passphrase",
      },
    ],
  },
  seaweedfs: {
    externalFiles: [],
    credentials: [
      {
        source: "SEAWEEDFS_TOFU_ADMIN_ACCESS_KEY_ID",
        target: "TF_VAR_seaweedfs_access_key_id",
      },
      {
        source: "SEAWEEDFS_TOFU_ADMIN_SECRET_ACCESS_KEY",
        target: "TF_VAR_seaweedfs_secret_access_key",
      },
    ],
  },
  tailscale: {
    externalFiles: [],
    credentials: [
      {
        source: "TAILSCALE_OAUTH_CLIENT_ID",
        target: "TAILSCALE_OAUTH_CLIENT_ID",
      },
      {
        source: "TAILSCALE_OAUTH_CLIENT_SECRET",
        target: "TAILSCALE_OAUTH_CLIENT_SECRET",
      },
    ],
  },
};

export function parseTofuStack(value: string): TofuStack {
  const stack = TofuStackSchema.safeParse(value);
  if (!stack.success) throw new Error(`Unknown OpenTofu stack: ${value}`);
  return stack.data;
}
