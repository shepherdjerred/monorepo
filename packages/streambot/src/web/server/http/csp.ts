import { ARTWORK_HOSTS } from "@shepherdjerred/streambot/metadata/public-artwork.ts";
import { ANALYTICS_SITE } from "@shepherdjerred/streambot/web/shared/analytics-site.ts";

/**
 * The one Content-Security-Policy every response carries. Beyond `'self'` it allows only the
 * artwork hosts (images); when analytics can run on this origin, the first-party analytics ingest
 * origin (`connect-src` only — the analytics client is bundled as first-party ESM, so no external
 * `script-src` is ever needed); and the origin of the Bugsink DSN the server hands to browsers.
 * With analytics off (any origin but the registered production host, where the client never loads
 * the tracker) or no public DSN, those sources are absent. `new URL(...).origin` drops the DSN's
 * key, so the policy never carries it.
 */
export function contentSecurityPolicy(options: {
  readonly analytics: boolean;
  readonly bugsinkDsn: string | null;
}): string {
  const connect = ["'self'"];
  if (options.analytics) {
    connect.push(ANALYTICS_SITE.ingestHost);
  }
  if (options.bugsinkDsn !== null)
    connect.push(new URL(options.bugsinkDsn).origin);
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' " +
      ARTWORK_HOSTS.map((host) => "https://" + host).join(" "),
    "connect-src " + connect.join(" "),
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
}
