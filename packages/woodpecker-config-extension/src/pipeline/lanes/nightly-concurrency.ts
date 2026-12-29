// Woodpecker assigns an agent slot before Kueue can prioritize a pod. Four
// serial groups leave half of the eight general PR slots available for trains.
// Every occurrence of a given check uses the same group, even across requests.
const PAPER = "paper-e2e-nightly";
const SMOKE = "paper-smoke-nightly";
const SCOUT = "scout-design-audit-nightly";
const EXTENDED = "verify-extended";

const GROUPS = {
  [PAPER]: PAPER,
  "paper-full-nightly": PAPER,

  [SMOKE]: SMOKE,
  "playwright-apps-e2e": SMOKE,
  "playwright-media-e2e": SMOKE,
  "verify-coverage-nightly": SMOKE,

  [SCOUT]: SCOUT,

  [EXTENDED]: EXTENDED,
  "playwright-e2e": EXTENDED,
  "verify-browser-coverage-nightly": EXTENDED,
} as const;

export function nightlyConcurrency(key: keyof typeof GROUPS) {
  return { limit: 1, group: GROUPS[key] } as const;
}
