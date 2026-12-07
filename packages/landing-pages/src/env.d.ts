/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />

interface ImportMetaEnv {
  readonly PUBLIC_ANALYTICS_PROJECT_TOKEN: string;
  readonly THE_STORM_JAVA_ADDRESS: string;
  readonly THE_STORM_BEDROCK_HOST: string;
  readonly THE_STORM_BEDROCK_PORT: string;
  readonly THE_STORM_DISCORD_LANDING: string;
  readonly THE_STORM_DISCORD_ABOUT: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
