/** Kinds whose success moved the accepted selection (V1). */
export const ACCEPTING_KINDS = [
  "deploy",
  "promote",
  "rollback",
  "rebind",
  "retire-host",
  "channel-publish",
  "operator-run",
  // Section 7: a carried selection is an accepted selection (L1, V2).
  "carry",
  "upgrade-control-plane",
  "root-release",
  "tofu-apply",
];
