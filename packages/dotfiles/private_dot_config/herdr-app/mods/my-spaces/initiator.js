// Provider-limit and initiator-tab space filtering helpers for my-spaces.

const PROVIDER = {
  "claude-code": "claude-code",
  claude: "claude-code",
  codex: "codex",
  antigravity: "antigravity",
  agy: "antigravity",
  gemini: "antigravity",
  grok: "grok",
  "grok-build": "grok",
  muse: "muse",
};

const fromArgv = (argv) =>
  argv
    .flatMap((a) => a.split(/[\s'"]+/))
    .map((w) =>
      w
        .split(/[\\/]/)
        .pop()
        .replace(/\.exe$/i, "")
        .toLowerCase(),
    )
    .find((w) => PROVIDER[w]);

export function allAtLimit(s, ps, argvOf, limits) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  const provider = (p) =>
    PROVIDER[p.app] ??
    PROVIDER[p.program?.key] ??
    PROVIDER[fromArgv(argvOf.get(p.terminal) ?? [])];
  const mine = ps.filter(
    (p) =>
      tabs.has(p.tab) &&
      (Boolean(p.program?.agent) || provider(p) !== undefined),
  );
  return mine.length > 0 && mine.every((p) => limits[provider(p)]);
}

export function spaceLiveTerminals(s, ps, termByAddr) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  const seen = new Set();
  const live = [];
  for (const p of ps) {
    if (!p.terminal || !tabs.has(p.tab) || seen.has(p.terminal)) continue;
    seen.add(p.terminal);
    const term = termByAddr.get(p.terminal);
    if (term?.state === "live") live.push(term);
  }
  return live;
}

export function matchesInitiatorTab(s, ps, termByAddr, tab) {
  if (tab !== "human" && tab !== "machine") return true;
  const live = spaceLiveTerminals(s, ps, termByAddr);
  if (tab === "human") {
    if (s.active) return true;
    return !(
      live.length > 0 &&
      live.every((k) => k.labels?.["agent.initiator"] === "machine")
    );
  }
  return live.some((k) => k.labels?.["agent.initiator"] === "machine");
}
