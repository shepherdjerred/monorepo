/// <reference types="astro/client" />
import "@astrojs/starlight";

declare global {
  interface ImportMetaEnv {
    readonly PUBLIC_STORM_FORUM_PRODUCTION_ACTIVE: boolean;
    readonly PUBLIC_STORM_BRAND_REVISION: string;
  }

  var sjAnalytics:
    | {
        capture?: (name: string, props: Record<string, string>) => void;
      }
    | undefined;
}
