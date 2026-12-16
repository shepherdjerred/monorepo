import { ArrowLeftIcon } from "lucide-react";
import {
  DEFAULT_PLATFORM_SURFACES,
  type PlatformSurfaces,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces-data.ts";

export type ReturnContext = {
  readonly fromId: string;
  readonly label: string;
  readonly href: string;
};

export type AllowedOriginEntry = {
  readonly label: string;
  readonly host: string;
};

/** Builds the strict `appId -> { label, host }` allowlist from `PlatformSurfaces`. */
export function allowedReturnOriginsFromSurfaces(
  surfaces: PlatformSurfaces = DEFAULT_PLATFORM_SURFACES,
): Readonly<Record<string, AllowedOriginEntry>> {
  const map: Record<string, AllowedOriginEntry> = {};
  for (const console of surfaces.operatorConsoles) {
    map[console.id] = { label: console.label, host: console.host };
  }
  for (const app of surfaces.personalApps) {
    map[app.id] = { label: app.label, host: app.host };
  }
  return map;
}

const DEFAULT_ALLOWED_ORIGINS = allowedReturnOriginsFromSurfaces();

function isSafeRelativePath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  if (path.includes("\\")) return false;
  for (const char of path) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x7f || code < 0x20) return false;
  }
  return true;
}

function normaliseAllowedMap(
  allowedHosts:
    | Readonly<Record<string, string | AllowedOriginEntry>>
    | undefined,
): Readonly<Record<string, AllowedOriginEntry>> {
  if (allowedHosts === undefined) return DEFAULT_ALLOWED_ORIGINS;
  const map: Record<string, AllowedOriginEntry> = {};
  for (const [id, value] of Object.entries(allowedHosts)) {
    if (typeof value === "string") {
      const known = DEFAULT_ALLOWED_ORIGINS[id];
      map[id] = { label: known?.label ?? id, host: value };
    } else {
      map[id] = value;
    }
  }
  return map;
}

/**
 * Parses cross-origin return context (`?from=<appId>&returnTo=<path>`) against
 * a strict `APP_HOSTS` allowlist. Rejects unknown origins, protocol-relative
 * paths (`//evil.test`), backslashes, and control characters so return chips
 * can never become open redirects.
 */
export function parseReturnContext(
  search: string | URLSearchParams,
  allowedHosts?: Readonly<Record<string, string | AllowedOriginEntry>>,
): ReturnContext | null {
  const params =
    typeof search === "string"
      ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
      : search;
  const fromId = params.get("from")?.trim();
  if (fromId === undefined || fromId === "") return null;
  const allowlist = normaliseAllowedMap(allowedHosts);
  const originEntry = allowlist[fromId];
  if (originEntry === undefined) return null;

  const rawReturnTo = params.get("returnTo");
  const returnPath =
    rawReturnTo === null || rawReturnTo === "" ? "/" : rawReturnTo;
  if (!isSafeRelativePath(returnPath)) return null;

  let origin: URL;
  try {
    origin = new URL(originEntry.host);
  } catch {
    return null;
  }
  if (origin.protocol !== "https:" && origin.protocol !== "http:") return null;
  const resolved = new URL(returnPath, `${origin.origin}/`);
  if (resolved.origin !== origin.origin) return null;

  return {
    fromId,
    label: originEntry.label,
    href: resolved.toString(),
  };
}

/** Builds a cross-origin link carrying `?from=<appId>&returnTo=<path>`. */
export function buildCrossOriginHref(options: {
  readonly targetHost: string;
  readonly path?: string;
  readonly fromAppId?: string;
  readonly returnTo?: string;
}): string {
  const targetPath = options.path ?? "/";
  const url = new URL(
    targetPath,
    `${options.targetHost.replace(/\/+$/u, "")}/`,
  );
  if (options.fromAppId !== undefined && options.fromAppId !== "") {
    url.searchParams.set("from", options.fromAppId);
    if (
      options.returnTo !== undefined &&
      options.returnTo !== "" &&
      isSafeRelativePath(options.returnTo)
    ) {
      url.searchParams.set("returnTo", options.returnTo);
    }
  }
  return url.toString();
}

/** Reads `parseReturnContext` from `globalThis.location.search`, or `null` in SSR. */
export function readBrowserReturnContext(
  allowedHosts?: Readonly<Record<string, string | AllowedOriginEntry>>,
): ReturnContext | null {
  if (!("location" in globalThis)) return null;
  return parseReturnContext(globalThis.location.search, allowedHosts);
}

export type ReturnChipProps = {
  readonly context: ReturnContext;
};

/** Compact `← Back to <Origin>` return chip rendered in `HeaderBar`. */
export function ReturnChip({ context }: ReturnChipProps): React.JSX.Element {
  return (
    <a className="ui-return-chip" href={context.href}>
      <ArrowLeftIcon aria-hidden="true" />
      <span>Back to {context.label}</span>
    </a>
  );
}
