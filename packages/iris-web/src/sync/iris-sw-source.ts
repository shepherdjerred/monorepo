const BASE_PRECACHE_URLS: readonly string[] = [
  "/",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icon-192.png",
  "/icon-512.png",
];

const SW_CACHE_AND_NAV_HELPERS = `const STATIC_ASSET_RE =
  /^\\/(favicon|icon-|apple-touch-icon|manifest\\.webmanifest|splash\\/)/u;

function shouldBypassCache(pathname) {
  return (
    pathname === "/iris-sw.js" ||
    pathname === "/healthz" ||
    pathname === "/trpc" ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/trpc/")
  );
}

function isStaticAsset(pathname) {
  return pathname.startsWith("/assets/") || STATIC_ASSET_RE.test(pathname);
}

function isAppShellRoute(pathname) {
  return (
    pathname === "/" ||
    pathname === "/new" ||
    pathname.startsWith("/new/") ||
    pathname.startsWith("/c/") ||
    pathname === "/library" ||
    pathname.startsWith("/library/") ||
    pathname === "/brain" ||
    pathname.startsWith("/brain/") ||
    pathname === "/settings" ||
    pathname.startsWith("/settings/")
  );
}

async function pruneOldShellCaches() {
  const keys = await caches.keys();
  const stale = keys.filter(
    (key) => key.startsWith("iris-shell-") && key !== SHELL_CACHE,
  );
  await Promise.all(stale.map((key) => caches.delete(key)));
}

async function fetchAndCacheShell(cache) {
  const response = await fetch("/");
  if (
    response.ok &&
    response.status === 200 &&
    (response.type === "basic" || response.type === "default")
  ) {
    await cache.put("/", response.clone());
  }
  return response;
}

async function handleNavigate(request, pathname, event) {
  const cache = await caches.open(SHELL_CACHE);
  if (isAppShellRoute(pathname)) {
    const cached = await cache.match("/");
    if (cached) {
      if (event && typeof event.waitUntil === "function") {
        event.waitUntil(fetchAndCacheShell(cache).catch(() => undefined));
      }
      return cached;
    }
    try {
      return await fetchAndCacheShell(cache);
    } catch {
      const fallback = await caches.match("/");
      if (fallback) return fallback;
      return new Response("Offline", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
  }
  try {
    return await fetch(request);
  } catch {
    const fallback = await caches.match("/");
    if (fallback) return fallback;
    return new Response("Offline", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
}

async function handleStaticAsset(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.status === 200) {
    await cache.put(request, response.clone());
  }
  return response;
}`;

const SW_PUSH_HELPERS = `function parseBadgeCount(raw) {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.floor(raw);
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  }
  return undefined;
}

function readNonEmptyString(value) {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function parsePushPayload(event) {
  const fallbackBody = event.data ? event.data.text() : "New update";
  const fallback = {
    title: "Iris",
    body: fallbackBody || "New update",
    url: "/",
    tag: "iris-push",
    badge: undefined,
  };
  if (!event.data) return fallback;
  try {
    const parsed = event.data.json();
    if (!parsed || typeof parsed !== "object") return fallback;
    const declarative =
      parsed.notification && typeof parsed.notification === "object"
        ? parsed.notification
        : null;
    const source = declarative || parsed;
    const title =
      readNonEmptyString(source.title) ||
      readNonEmptyString(parsed.title) ||
      "Iris";
    const body =
      typeof source.body === "string"
        ? source.body
        : typeof parsed.body === "string"
          ? parsed.body
          : "";
    const url =
      readNonEmptyString(source.navigate) ||
      readNonEmptyString(source.url) ||
      readNonEmptyString(parsed.navigate) ||
      readNonEmptyString(parsed.url) ||
      "/";
    const tag =
      readNonEmptyString(source.tag) ||
      readNonEmptyString(parsed.tag) ||
      "iris-push";
    const badge = parseBadgeCount(
      source.app_badge !== undefined
        ? source.app_badge
        : source.badge !== undefined
          ? source.badge
          : parsed.app_badge !== undefined
            ? parsed.app_badge
            : parsed.badge,
    );
    return { title, body, url, tag, badge };
  } catch {
    return fallback;
  }
}

async function applyPushBadge(badge) {
  if (typeof badge !== "number") return;
  const reg = self.registration;
  if (!reg || typeof reg.setAppBadge !== "function") return;
  try {
    if (badge > 0) {
      await reg.setAppBadge(badge);
    } else if (typeof reg.clearAppBadge === "function") {
      await reg.clearAppBadge();
    }
  } catch {
    // Ignore Badging API failures in unsupported browser contexts.
  }
}

function resolveNotificationUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl, self.location.origin);
    if (parsed.origin === self.location.origin) return parsed.href;
  } catch {
    // Fall back to app root on malformed URLs.
  }
  return new URL("/", self.location.origin).href;
}

async function openOrFocusWindow(targetUrl) {
  const windowClients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const sameOrigin = windowClients.find((client) => {
    try {
      return new URL(client.url).origin === self.location.origin;
    } catch {
      return false;
    }
  });
  if (sameOrigin) {
    await sameOrigin.focus();
    if (
      sameOrigin.url !== targetUrl &&
      typeof sameOrigin.navigate === "function"
    ) {
      try {
        await sameOrigin.navigate(targetUrl);
      } catch {
        // Ignore navigation restrictions on focused window clients.
      }
    }
    return;
  }
  await self.clients.openWindow(targetUrl);
}`;

const SW_EVENT_LISTENERS = `self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => undefined),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(pruneOldShellCaches().then(() => self.clients.claim()));
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (shouldBypassCache(url.pathname)) return;
  if (request.mode === "navigate") {
    event.respondWith(handleNavigate(request, url.pathname, event));
    return;
  }
  if (isStaticAsset(url.pathname)) {
    event.respondWith(handleStaticAsset(request));
  }
});

self.addEventListener("push", (event) => {
  const payload = parsePushPayload(event);
  const title =
    typeof payload.title === "string" && payload.title !== ""
      ? payload.title
      : "Iris";
  const body = typeof payload.body === "string" ? payload.body : "";
  const tag =
    typeof payload.tag === "string" && payload.tag !== ""
      ? payload.tag
      : "iris-push";
  const url =
    typeof payload.url === "string" && payload.url !== "" ? payload.url : "/";
  event.waitUntil(
    Promise.all([
      applyPushBadge(payload.badge),
      self.registration.showNotification(title, {
        body,
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        tag,
        data: { url },
      }),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data;
  const rawUrl = data && typeof data.url === "string" ? data.url : "/";
  event.waitUntil(openOrFocusWindow(resolveNotificationUrl(rawUrl)));
});`;

function buildPrecacheUrls(
  extraPrecacheUrls: readonly string[],
): readonly string[] {
  const seen = new Set<string>(BASE_PRECACHE_URLS);
  for (const raw of extraPrecacheUrls) {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("//") || trimmed.includes("://")) {
      continue;
    }
    const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    seen.add(normalized);
  }
  return [...seen];
}

export function renderIrisServiceWorker(
  versionHash: string,
  extraPrecacheUrls: readonly string[] = [],
): string {
  const safeVersion = versionHash.replaceAll(/[^\w-]/gu, "");
  const precacheJson = JSON.stringify(
    buildPrecacheUrls(extraPrecacheUrls),
    null,
    2,
  );
  return [
    `const SHELL_CACHE = "iris-shell-${safeVersion || "v1"}";`,
    `const PRECACHE_URLS = ${precacheJson};`,
    SW_CACHE_AND_NAV_HELPERS,
    SW_PUSH_HELPERS,
    SW_EVENT_LISTENERS,
    "",
  ].join("\n\n");
}
