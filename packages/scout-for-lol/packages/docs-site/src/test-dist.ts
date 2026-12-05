/**
 * Prod tests read `dist/` produced by Turbo's `build` task; beta tests read
 * `node_modules/.astro-beta-dist` so they never clobber `dist/` or race `build`.
 */
const distRelative =
  Bun.env.PUBLIC_SCOUT_SITE_FLAVOR === "beta"
    ? "../node_modules/.astro-beta-dist"
    : "../dist";

export const DIST = new URL(distRelative, import.meta.url).pathname;
