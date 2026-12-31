/** Formatters that turn a broker scope key into the text shown on an approval. */

export function stripPrefix(value: string, prefix: string): string {
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

export function formatHaScope(scopeKey: string): string {
  const rest = stripPrefix(scopeKey, "ha:").trim();
  if (rest === "") return "Home Assistant";
  if (rest.startsWith("event:"))
    return `Home Assistant · event ${rest.slice(6)}`;
  return `Home Assistant · ${rest.replaceAll(":", " · ")}`;
}

export function formatTrackerScope(scopeKey: string): string {
  const rest = stripPrefix(scopeKey, "tracker:").trim();
  const [team, mode] = rest.split(":");
  if (team === undefined || team === "") return "Tracker";
  if (mode === "delete") return `Tracker · ${team} (delete)`;
  if (mode !== undefined && mode !== "") return `Tracker · ${team} · ${mode}`;
  return `Tracker · ${team}`;
}

export function formatCredentialScope(scopeKey: string): string {
  const trimmed = scopeKey.trim();
  const schemeIdx = trimmed.indexOf("://");
  const minSplitIdx = schemeIdx === -1 ? 0 : schemeIdx + 2;
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon > minSplitIdx) {
    const itemRef = trimmed.slice(0, lastColon);
    const cmdHead = trimmed.slice(lastColon + 1);
    return `1Password · ${itemRef} · ${cmdHead}`;
  }
  return trimmed.length > 0 ? `1Password · ${trimmed}` : "1Password";
}

export function formatForumScope(scopeKey: string): string {
  return stripPrefix(scopeKey, "forum:") === "write"
    ? "The Storm forum"
    : scopeKey;
}
