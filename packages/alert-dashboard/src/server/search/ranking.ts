import type { HubFederatedSearchItem } from "@shepherdjerred/console-client/hub-search";
import type { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import type {
  FlagsFlagSummary,
  GolinkLink,
} from "@shepherdjerred/ops-model/facets.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";

import { PER_SOURCE_LIMIT, absoluteHref } from "#server/search-sources";

const CANONICAL_ENTITY_REF_RE = /^(?:AI|SJ|FM|INC|SEC|ERR|EXP|MB|MT)-\d+$/iu;

export function parseCanonicalEntityRef(query: string): string | null {
  const trimmed = query.trim();
  return CANONICAL_ENTITY_REF_RE.test(trimmed) ? trimmed.toUpperCase() : null;
}

function isExactCanonicalRefMatch(
  item: HubFederatedSearchItem,
  exactRef: string,
): boolean {
  if (item.id.toUpperCase().endsWith(`:${exactRef}`)) return true;
  const upperLabel = item.label.toUpperCase();
  return (
    upperLabel === exactRef ||
    upperLabel.startsWith(`${exactRef} · `) ||
    upperLabel.startsWith(`${exactRef} `)
  );
}

/**
 * Ranks federated search items so exact canonical entity refs (`AI-N`, `SJ-N`,
 * `FM-N`, `INC-N`, `SEC-N`, `ERR-N`, `EXP-N`, `MB-N`, `MT-N`) always appear
 * first, while preserving relative source order within each tier and
 * deduplicating by item id.
 */
export function rankSearchResults(
  items: readonly HubFederatedSearchItem[],
  query: string,
): readonly HubFederatedSearchItem[] {
  const exactRef = parseCanonicalEntityRef(query);
  const ordered =
    exactRef === null
      ? items
      : [
          ...items.filter((item) => isExactCanonicalRefMatch(item, exactRef)),
          ...items.filter((item) => !isExactCanonicalRefMatch(item, exactRef)),
        ];
  const seen = new Set<string>();
  const deduped: HubFederatedSearchItem[] = [];
  for (const item of ordered) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    deduped.push(item);
  }
  return deduped;
}

export async function runSource(params: {
  readonly name: string;
  readonly parentSignal: AbortSignal;
  readonly timeoutMs: number;
  readonly degraded: string[];
  readonly load: (
    signal: AbortSignal,
  ) => Promise<readonly HubFederatedSearchItem[]>;
}): Promise<readonly HubFederatedSearchItem[]> {
  const controller = new AbortController();
  const abortFromParent = (): void => {
    controller.abort(params.parentSignal.reason);
  };
  if (params.parentSignal.aborted) {
    abortFromParent();
  } else {
    params.parentSignal.addEventListener("abort", abortFromParent, {
      once: true,
    });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<{ readonly ok: false }>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(
        new DOMException("Source search timed out", "TimeoutError"),
      );
      resolve({ ok: false });
    }, params.timeoutMs);
  });
  const runLoad = async (): Promise<
    | { readonly ok: true; readonly items: readonly HubFederatedSearchItem[] }
    | { readonly ok: false }
  > => {
    try {
      return { ok: true, items: await params.load(controller.signal) };
    } catch {
      return { ok: false };
    }
  };
  try {
    const outcome = await Promise.race([runLoad(), deadline]);
    if (outcome.ok) return outcome.items;
    params.degraded.push(params.name);
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    params.parentSignal.removeEventListener("abort", abortFromParent);
  }
}

export function searchOpsFlags(
  flags: readonly FlagsFlagSummary[],
  query: string,
): readonly HubFederatedSearchItem[] {
  const needle = query.toLowerCase();
  return flags
    .filter(
      (flag) =>
        flag.key.toLowerCase().includes(needle) ||
        flag.namespace.toLowerCase().includes(needle) ||
        (flag.issue?.toLowerCase().includes(needle) ?? false) ||
        (flag.experimentId?.toLowerCase().includes(needle) ?? false) ||
        (flag.defaultOffReason?.toLowerCase().includes(needle) ?? false),
    )
    .slice(0, PER_SOURCE_LIMIT)
    .map((flag) => ({
      id: `flag:${flag.namespace}:${flag.key}`,
      category: "Flags",
      label: flag.key,
      detail: `${flag.namespace} · prod ${flag.prodEnabled ? "on" : "off"} · beta ${flag.betaEnabled ? "on" : "off"}`,
      href: absoluteHref(
        APP_HOSTS.flags,
        `/${encodeURIComponent(flag.namespace)}/prod/${encodeURIComponent(flag.key)}`,
      ),
      icon: "flag",
    }));
}

export function searchOpsGolinks(
  links: readonly GolinkLink[],
  query: string,
): readonly HubFederatedSearchItem[] {
  const needle = query.toLowerCase();
  return links
    .filter(
      (link) =>
        link.slug.toLowerCase().includes(needle) ||
        link.targetUrl.toLowerCase().includes(needle) ||
        link.tier.toLowerCase().includes(needle),
    )
    .slice(0, PER_SOURCE_LIMIT)
    .map((link) => ({
      id: `golink:${link.slug}`,
      category: "Golink",
      label: `go/${link.slug}`,
      detail: [link.tier, link.targetUrl].filter(Boolean).join(" · "),
      href: absoluteHref(APP_HOSTS.golink, `/${encodeURIComponent(link.slug)}`),
      icon: "link",
    }));
}

export function formatLocalAlertItems(
  items: readonly {
    readonly id: string;
    readonly summary: string;
    readonly alertname: string;
    readonly lifecycleState: string;
    readonly labels: Readonly<Record<string, string | undefined>>;
  }[],
): readonly HubFederatedSearchItem[] {
  return items.map((alert) => ({
    id: `alert:${alert.id}`,
    category: alert.labels["category"] === "household" ? "House" : "Alerts",
    label: alert.summary,
    detail: `${alert.alertname} · ${alert.lifecycleState}`,
    href: absoluteHref(
      APP_HOSTS.hub,
      `/alerts/${encodeURIComponent(alert.id)}`,
    ),
    icon: "bell-ring",
  }));
}

export function searchCatalogServices(
  services: ServiceIndex,
  query: string,
): readonly HubFederatedSearchItem[] {
  const needle = query.toLowerCase();
  return services.services
    .filter(
      (service) =>
        service.id.toLowerCase().includes(needle) ||
        service.title.toLowerCase().includes(needle) ||
        service.namespaces.some((ns) => ns.toLowerCase().includes(needle)) ||
        (service.package?.toLowerCase().includes(needle) ?? false),
    )
    .slice(0, PER_SOURCE_LIMIT)
    .map((service) => ({
      id: `service:${service.id}`,
      category: "Services",
      label: service.title,
      detail: `${service.id} · ${service.kind}`,
      href: absoluteHref(
        APP_HOSTS.hub,
        `/services/${encodeURIComponent(service.id)}`,
      ),
      icon: "house",
    }));
}
