/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />

interface ImportMetaEnv {
  readonly PUBLIC_ANALYTICS_PROJECT_TOKEN: string;
  readonly PUBLIC_BUGSINK_RELEASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
