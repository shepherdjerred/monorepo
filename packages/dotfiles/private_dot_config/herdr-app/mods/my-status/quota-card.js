// Quota hover-card formatting helpers for my-status.

export const ICON = {
  "claude-code": "mods/my-status/icons/claude.svg",
  codex: "mods/my-status/icons/codex.svg",
  antigravity: "mods/my-status/icons/antigravity.svg",
  "antigravity-gemini": "mods/my-status/icons/antigravity.svg",
  "antigravity-3p": "mods/my-status/icons/antigravity.svg",
  grok: "icons/grok.svg",
  kimi: "mods/my-status/icons/kimi.svg",
  muse: "icons/muse.svg",
};

const pct = (n) => `${Math.round(n)}%`;

function poolLine(p) {
  if (!p.available && p.reason) return `${p.name}: ${p.reason}`;
  const parts = [];
  if (p.budgetUsed != null)
    parts.push(`${p.budgetKind ?? "budget"} ${pct(p.budgetUsed)}`);
  if (p.fiveHourUsed != null) parts.push(`5h ${pct(p.fiveHourUsed)}`);
  if (p.budgetResetsIn) parts.push(`resets ${p.budgetResetsIn}`);
  return `${p.name}: ${parts.join(" · ") || "available"}`;
}

export function details(q, out) {
  const windowLines =
    Array.isArray(q.windows) && q.windows.length > 0
      ? q.windows.map(
          (w) =>
            `${w.id}: ${w.used == null ? "unknown" : pct(w.used)} used${w.resetsAt ? ` · resets ${w.resetsAt}` : ""}`,
        )
      : null;
  const poolLines =
    Array.isArray(q.pools) && q.pools.length > 0 ? q.pools.map(poolLine) : null;
  return [
    q.accountLabel && `Account: ${q.accountLabel}`,
    q.plan && `Plan: ${q.plan}`,
    ...(windowLines ??
      poolLines ?? [
        q.fiveHourUsed != null && `5-hour: ${pct(q.fiveHourUsed)} used`,
        q.budgetUsed != null &&
          `${q.budgetKind === "monthly" ? "Monthly" : q.budgetKind === "weekly" ? "Weekly" : "Budget"}: ${pct(q.budgetUsed)} used`,
        q.budgetResetsIn && `Resets in ${q.budgetResetsIn}`,
      ]),
    out && `At limit: ${out.reason}`,
    !out && q.reason && `Gateway: ${q.reason}`,
    q.snapshotAge && `Snapshot ${q.snapshotAge}`,
  ].filter(Boolean);
}

export function headroom(q, out, t) {
  const used = [q.fiveHourUsed, q.budgetUsed].filter((n) => n != null);
  const partialLimit =
    Array.isArray(q.pools) && q.pools.some((p) => !p.available);
  return out
    ? t.blocked
    : used.length === 0
      ? t.dim
      : partialLimit || Math.max(...used) >= 80
        ? t.working
        : t.done;
}

export function estimatedCardHeight(lines) {
  const wrapped = lines.reduce(
    (sum, line) => sum + Math.max(1, Math.ceil(String(line).length / 26)),
    0,
  );
  return 74 + wrapped * 20;
}

export function readGatewayKey(sharedFn, key, legacy, fallback) {
  const cur = sharedFn(key);
  if (cur !== undefined) return cur;
  const old = sharedFn(legacy);
  return old === undefined ? fallback : old;
}
