export type FirstPartyService =
  | "artifacts"
  | "tracker"
  | "forum"
  | "facet"
  | "hub"
  | "delivery"
  | "errors"
  | "flags"
  | "llm-gateway";

export type ParsedFirstPartyLink = {
  readonly url: string;
  readonly service: FirstPartyService;
  readonly serviceLabel: string;
  readonly key: string;
  readonly subtitle: string;
  readonly previewable: boolean;
};

const TAILNET_SUFFIX = ".tailnet-1a49.ts.net";
const URL_IN_TEXT_RE =
  /https:\/\/[a-z0-9-]+\.tailnet-1a49\.ts\.net[^\s<>)"'`]*/giu;
const TRAILING_PUNCT_RE = /[.,;:!?)\]]+$/u;

function parseTrackerPath(pathname: string): {
  readonly service: "tracker" | "forum";
  readonly serviceLabel: string;
  readonly key: string;
  readonly subtitle: string;
  readonly previewable: boolean;
} {
  const issueMatch = /^\/issues\/([A-Z]{2,6}-\d+)\b/iu.exec(pathname);
  if (issueMatch?.[1] !== undefined) {
    return {
      service: "tracker",
      serviceLabel: "Tracker",
      key: issueMatch[1].toUpperCase(),
      subtitle: "Issue",
      previewable: true,
    };
  }
  const forumMatch = /^\/forum\/(FM-\d+|[0-9a-f-]{36})\b/iu.exec(pathname);
  if (forumMatch?.[1] !== undefined) {
    const rawKey = forumMatch[1];
    return {
      service: "forum",
      serviceLabel: "Forum",
      key: rawKey.toUpperCase().startsWith("FM-")
        ? rawKey.toUpperCase()
        : rawKey.slice(0, 8),
      subtitle: "Thread",
      previewable: true,
    };
  }
  return {
    service: "tracker",
    serviceLabel: "Tracker",
    key:
      pathname === "/" ? "Board" : pathname.replace(/^\/+/u, "").slice(0, 32),
    subtitle: "Tracker",
    previewable: false,
  };
}

function parseArtifactsPath(pathname: string): {
  readonly key: string;
  readonly subtitle: string;
  readonly previewable: boolean;
} {
  const boardMatch = /^\/b\/([\w.-]+)\b/iu.exec(pathname);
  if (boardMatch?.[1] !== undefined) {
    return { key: boardMatch[1], subtitle: "Board", previewable: true };
  }
  const artifactMatch = /^\/a\/([\w.-]+)\b/iu.exec(pathname);
  if (artifactMatch?.[1] !== undefined) {
    return { key: artifactMatch[1], subtitle: "Artifact", previewable: true };
  }
  return {
    key: pathname === "/" ? "Home" : pathname.replace(/^\/+/u, "").slice(0, 32),
    subtitle: "Review",
    previewable: false,
  };
}

function parseHubPath(pathname: string): {
  readonly key: string;
  readonly subtitle: string;
} {
  const incidentMatch = /^\/incidents\/(INC-\d+)\b/iu.exec(pathname);
  if (incidentMatch?.[1] !== undefined) {
    return { key: incidentMatch[1].toUpperCase(), subtitle: "Incident" };
  }
  const expMatch = /^\/experiments\/(EXP-\d+|[a-z0-9-]+)\b/iu.exec(pathname);
  if (expMatch?.[1] !== undefined) {
    return { key: expMatch[1].toUpperCase(), subtitle: "Experiment" };
  }
  return {
    key:
      pathname === "/"
        ? "Overview"
        : pathname.replace(/^\/+/u, "").slice(0, 32),
    subtitle: "Hub",
  };
}

const SIMPLE_SERVICES: Readonly<
  Record<
    string,
    { readonly service: FirstPartyService; readonly label: string }
  >
> = {
  tasknotes: { service: "facet", label: "Facet" },
  facet: { service: "facet", label: "Facet" },
  delivery: { service: "delivery", label: "Delivery" },
  errors: { service: "errors", label: "Errors" },
  flags: { service: "flags", label: "Flags" },
  "llm-gateway": { service: "llm-gateway", label: "LLM Gateway" },
};

export function parseFirstPartyLink(
  rawUrl: string,
): ParsedFirstPartyLink | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  if (!host.endsWith(TAILNET_SUFFIX)) return null;
  const subdomain = host.slice(0, -TAILNET_SUFFIX.length);
  const cleanUrl = parsed.toString();

  if (subdomain === "tracker") {
    return { url: cleanUrl, ...parseTrackerPath(parsed.pathname) };
  }
  if (subdomain === "artifacts") {
    return {
      url: cleanUrl,
      service: "artifacts",
      serviceLabel: "Artifacts",
      ...parseArtifactsPath(parsed.pathname),
    };
  }
  if (subdomain === "hub") {
    return {
      url: cleanUrl,
      service: "hub",
      serviceLabel: "Hub",
      ...parseHubPath(parsed.pathname),
      previewable: false,
    };
  }
  const simple = SIMPLE_SERVICES[subdomain];
  if (simple === undefined) return null;
  const key =
    parsed.pathname === "/"
      ? simple.label
      : parsed.pathname.replace(/^\/+/u, "").slice(0, 36);
  return {
    url: cleanUrl,
    service: simple.service,
    serviceLabel: simple.label,
    key,
    subtitle: simple.label,
    previewable: false,
  };
}

export function extractFirstPartyLinks(
  markdown: string,
  limit = 6,
): readonly ParsedFirstPartyLink[] {
  const seen = new Set<string>();
  const out: ParsedFirstPartyLink[] = [];
  for (const match of markdown.matchAll(URL_IN_TEXT_RE)) {
    const raw = match[0].replace(TRAILING_PUNCT_RE, "");
    const parsed = parseFirstPartyLink(raw);
    if (parsed === null || seen.has(parsed.url)) continue;
    seen.add(parsed.url);
    out.push(parsed);
    if (out.length >= limit) break;
  }
  return out;
}
