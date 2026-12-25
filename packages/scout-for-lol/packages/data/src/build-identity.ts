/**
 * Placeholder value stamped for a build's version / gitSha / contractHash when
 * the real value is absent — local dev and pre-feature builds. The web
 * bundle's contract-mismatch check (`isContractMismatch` in the app's
 * build-info) treats this sentinel on *either* side as "no mismatch", so the
 * backend also returns it as the `contractHash` of `GET /api/version` for
 * sessions that must not see the owner-only mismatch diagnostic. Shared here
 * so the app and backend never drift on the literal.
 */
export const DEV_PLACEHOLDER = "dev";

const CANONICAL_RELEASE_VERSION = /^2\.0\.0-[1-9]\d*$/;
const BAKE_NUMBER = /^[1-9]\d*$/;

/**
 * Human-facing Scout version (`2.0.0-<build>`). Image bakes stamp the raw
 * `CI_RELEASE_NUMBER` as `VERSION`; site release state already carries the
 * canonical form. The archive digest (`scout-site@sha256:…`) stays the
 * Bugsink/S3 identity and is not rewritten here — unknown strings pass
 * through so a mixed-generation owner diagnostic cannot crash.
 */
export function scoutReleaseVersion(raw: string): string {
  if (raw === DEV_PLACEHOLDER || CANONICAL_RELEASE_VERSION.test(raw)) {
    return raw;
  }
  return BAKE_NUMBER.test(raw) ? `2.0.0-${raw}` : raw;
}

/** Written by scripts/lib/scout/scout-site-stamp.ts, which checks this name. */
const SITE_RELEASE_META = "scout-site-release";

type ReleasePage = {
  querySelector: (
    selector: string,
  ) => { getAttribute: (name: string) => string | null } | null;
};

/**
 * This page's content identity (`scout-site@sha256:…`), which the site release
 * writes into every page after the build. Undefined in local dev, in tests and
 * outside a browser.
 */
export function siteRelease(page: ReleasePage | undefined): string | undefined {
  const content = page
    ?.querySelector(`meta[name="${SITE_RELEASE_META}"]`)
    ?.getAttribute("content");
  return content === null || content === "" ? undefined : content;
}
