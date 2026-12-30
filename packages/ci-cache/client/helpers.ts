import { toast } from "@shepherdjerred/console-ui";
import type { NamespaceFilter, SummaryEntry } from "./types.ts";

export const CI_CACHE_ORIGIN = "https://ci-cache.tailnet-1a49.ts.net";

const SCOPE_TITLES: Readonly<Record<NamespaceFilter, string>> = {
  overview: "Overview",
  "turbo-main": "Turbo (main)",
  "turbo-pr": "Turbo (PR)",
  gradle: "Gradle",
  "sccache-main": "sccache (main)",
  "sccache-pr": "sccache (PR)",
};

/** Document `<title>` following the console-ui `"Page · App"` convention. */
export function pageDocumentTitle(selected: NamespaceFilter): string {
  return `${SCOPE_TITLES[selected]} · CI cache`;
}

/** Stable composite row key for a cached blob. */
export function entryKey(
  entry: Pick<SummaryEntry, "namespace" | "key">,
): string {
  return `${entry.namespace}:${entry.key}`;
}

/** Deduplicates largest and recent blob lists while preserving order. */
export function dedupeEntries(
  largest: readonly SummaryEntry[],
  recent: readonly SummaryEntry[],
): SummaryEntry[] {
  const seen = new Set<string>();
  const combined: SummaryEntry[] = [];
  for (const entry of [...largest, ...recent]) {
    const id = entryKey(entry);
    if (!seen.has(id)) {
      seen.add(id);
      combined.push(entry);
    }
  }
  return combined;
}

/** Maps a concrete cache namespace string to its sidebar scope filter. */
export function namespaceFilterFor(namespace: string): NamespaceFilter {
  if (namespace.startsWith("turbo:")) {
    return namespace.endsWith("-pull-request") ? "turbo-pr" : "turbo-main";
  }
  if (namespace.startsWith("gradle:")) {
    return "gradle";
  }
  if (namespace === "sccache:trusted") {
    return "sccache-main";
  }
  if (namespace === "sccache:pr") {
    return "sccache-pr";
  }
  return "overview";
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** Read-only CLI command to inspect the cache summary or a single namespace via curl + jq. */
export function cliSummaryCommand(namespace?: string): string {
  if (namespace === undefined) {
    return `curl -fsSL ${CI_CACHE_ORIGIN}/api/summary | jq '{totalStoredBytes, totalEntries, window24h, namespaces: [.namespaces[] | {namespace, entries, storedBytes, hitRate24h}]}'`;
  }
  return `curl -fsSL ${CI_CACHE_ORIGIN}/api/summary | jq --arg ns ${shellQuote(namespace)} '.namespaces[] | select(.namespace == $ns)'`;
}

/** Read-only CLI command to inspect a single indexed blob record via curl + jq. */
export function cliBlobCommand(
  entry: Pick<SummaryEntry, "namespace" | "key">,
): string {
  return `curl -fsSL ${CI_CACHE_ORIGIN}/api/summary | jq --arg ns ${shellQuote(entry.namespace)} --arg key ${shellQuote(entry.key)} '(.largestEntries + .recentEntries) | unique_by(.namespace + ":" + .key)[] | select(.namespace == $ns and .key == $key)'`;
}

/** Read-only CLI command to inspect Prometheus metrics from the ci-cache server. */
export function cliMetricsCommand(): string {
  return `curl -fsSL ${CI_CACHE_ORIGIN}/metrics | rg '^ci_cache_'`;
}

/** Read-only CLI command to tail live ci-cache pod logs. */
export function cliLogsCommand(): string {
  return "kubectl -n ci-cache logs deploy/ci-cache --tail=100";
}

/** Read-only CLI command to check brokered Turborepo remote cache status via toolkit. */
export function cliTurboDryCommand(): string {
  return "toolkit turbo run build --dry=json";
}

async function writeClipboard(
  clipboard: Clipboard,
  text: string,
  label: string,
): Promise<void> {
  try {
    await clipboard.writeText(text);
    toast.notify(`Copied ${label}`);
  } catch {
    toast.error(`Failed to copy ${label}`);
  }
}

/** Copies text to the clipboard and reports outcome via the shared toast region. */
export function copyText(text: string, label: string): void {
  const clipboard =
    typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (clipboard === undefined) {
    toast.error(`Clipboard unavailable for ${label}`);
    return;
  }
  void writeClipboard(clipboard, text, label);
}
