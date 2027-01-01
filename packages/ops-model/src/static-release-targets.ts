/**
 * Reviewed bucket ownership: the Delivery environment each bucket releases
 * through. Selected archive versions remain in PostgreSQL. An independent site
 * is its own service, `<bucket>/prod`; Scout's frontends ride Scout's
 * environments.
 */
export const STATIC_SITE_DESTINATIONS: Readonly<Record<string, string>> = {
  "statically-typed": "statically-typed/prod",
  "sjer-red": "sjer-red/prod",
  webring: "webring/prod",
  resume: "resume/prod",
  "scout-frontend": "scout-for-lol/prod",
  "scout-frontend-beta": "scout-for-lol/beta",
  "scout-design-system": "scout-design-system/prod",
  "better-skill-capped": "better-skill-capped/prod",
  "ts-mc-docs": "ts-mc-docs/prod",
  "glitter-boys": "glitter-boys/prod",
  "glitter-boys-ppl": "glitter-boys-ppl/prod",
  cook: "cook/prod",
  "cross-compilers": "cross-compilers/prod",
  "stocks-sjer-red": "stocks-sjer-red/prod",
  "landing-pages": "landing-pages/prod",
  "wiki-sjer-red": "wiki-sjer-red/prod",
};

export const SCOUT_SUPPORT_INBOX_EPOCH_KEY = "scout.supportInboxSchemaEpoch";
export const SCOUT_SUPPORT_INBOX_EPOCH = "1";
export const SCOUT_SUPPORT_INBOX_EPOCH_POINTER = `/helm/parameters/${SCOUT_SUPPORT_INBOX_EPOCH_KEY}`;

/** An archive produced by a Scout build that supports the retired inbox schema. */
export const SCOUT_SUPPORT_INBOX_ARCHIVES: Readonly<Record<string, string>> = {
  "scout-frontend": "archive:scout-frontend-support-inbox-v1",
  "scout-frontend-beta": "archive:scout-frontend-beta-support-inbox-v1",
};

/**
 * Historical v1 environment ids carried onto per-site catalog services;
 * retained solely for `delivery-catalog/migration.ts` rename tables.
 */
export const V1_STATIC_SITE_DESTINATIONS: Readonly<Record<string, string>> = {
  "statically-typed": "static-sites/statically-typed",
  "sjer-red": "static-sites/sjer-red",
  webring: "static-sites/webring",
  resume: "static-sites/resume",
  "scout-frontend": "scout-for-lol/prod",
  "scout-frontend-beta": "scout-for-lol/beta",
  "scout-design-system": "static-sites/scout-design-system",
  "better-skill-capped": "static-sites/better-skill-capped",
  "ts-mc-docs": "static-sites/ts-mc-docs",
  "glitter-boys": "static-sites/glitter-boys",
  "glitter-boys-ppl": "static-sites/glitter-boys-ppl",
  cook: "static-sites/cook",
  "cross-compilers": "static-sites/cross-compilers",
  "stocks-sjer-red": "static-sites/stocks-sjer-red",
  "wiki-sjer-red": "static-sites/wiki-sjer-red",
};
