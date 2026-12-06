import {
  hasNoindexMetaTag,
  hasRobotsNoindexHeader,
  parseHstsMaxAge,
  type SiteHealthCheckName,
  type SiteHealthCheckResult,
  type SiteHealthTarget,
} from "#shared/site-health/types.ts";

export const SITE_HEALTH_USER_AGENT = "homelab-site-health-probe/1.0";
export const SITE_HEALTH_REQUEST_TIMEOUT_MS = 10_000;
export const MIN_HSTS_MAX_AGE_SECONDS = 31_536_000;
export const NOT_FOUND_PROBE_PATH = "/__site-health-404-probe__/";

export type SiteHealthFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

function result(
  check: SiteHealthCheckName,
  ok: boolean,
  detail: string,
): SiteHealthCheckResult {
  return { check, ok, detail };
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchWithTimeout(
  fetchFn: SiteHealthFetch,
  url: string,
  redirect: "follow" | "manual" = "follow",
): Promise<Response> {
  return fetchFn(url, {
    method: "GET",
    redirect,
    headers: { "user-agent": SITE_HEALTH_USER_AGENT },
    signal: AbortSignal.timeout(SITE_HEALTH_REQUEST_TIMEOUT_MS),
  });
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort connection cleanup.
  }
}

function validateVisibility(
  target: SiteHealthTarget,
  robotsHeader: string | null,
  body: string,
): string | undefined {
  const headerNoindex = hasRobotsNoindexHeader(robotsHeader);
  if (target.visibility === "public") {
    return headerNoindex
      ? `unexpected X-Robots-Tag noindex on public site (${robotsHeader ?? ""})`
      : undefined;
  }
  if (target.visibility === "hidden-static") {
    return headerNoindex
      ? undefined
      : `missing X-Robots-Tag noindex header (${robotsHeader ?? "absent"})`;
  }
  return headerNoindex || hasNoindexMetaTag(body)
    ? undefined
    : "missing X-Robots-Tag noindex header and HTML robots noindex meta tag";
}

export async function checkRoot(
  target: SiteHealthTarget,
  fetchFn: SiteHealthFetch,
): Promise<SiteHealthCheckResult> {
  const url = `https://${target.host}/`;
  try {
    const response = await fetchWithTimeout(fetchFn, url);
    const body =
      target.visibility === "hidden-app" ? await response.text() : "";
    if (target.visibility !== "hidden-app") {
      await cancelBody(response);
    }

    if (response.status !== 200) {
      return result(
        "root_ok",
        false,
        `GET ${url} returned ${String(response.status)}`,
      );
    }

    const hsts = response.headers.get("strict-transport-security");
    const maxAge = parseHstsMaxAge(hsts);
    if (maxAge === undefined || maxAge < MIN_HSTS_MAX_AGE_SECONDS) {
      return result(
        "root_ok",
        false,
        `HSTS max-age too low or missing (${hsts ?? "absent"})`,
      );
    }

    if (target.expectCsp) {
      const csp = response.headers.get("content-security-policy");
      if (csp === null || csp.trim().length === 0) {
        return result(
          "root_ok",
          false,
          "missing Content-Security-Policy header",
        );
      }
    }

    const visibilityError = validateVisibility(
      target,
      response.headers.get("x-robots-tag"),
      body,
    );
    return visibilityError === undefined
      ? result("root_ok", true, `200 OK (hsts max-age=${String(maxAge)})`)
      : result("root_ok", false, visibilityError);
  } catch (error) {
    return result("root_ok", false, `request failed: ${errorDetail(error)}`);
  }
}

function hasExpectedSitemapLine(body: string, expectedUrl: string): boolean {
  const expectedLower = expectedUrl.toLowerCase();
  return body.split(/\r?\n/u).some((line) => {
    const match = /^\s*sitemap:\s*(\S+)\s*$/iu.exec(line);
    return match?.[1]?.toLowerCase() === expectedLower;
  });
}

function validateRobotsBody(
  target: SiteHealthTarget,
  body: string,
): string | undefined {
  if (!/^\s*user-agent:\s*\S+/imu.test(body)) {
    return "robots.txt lacks a User-agent directive (possible edge stub)";
  }

  const disallowsRoot = /^\s*disallow:\s*\/\s*$/imu.test(body);
  if (target.visibility === "hidden-static") {
    return disallowsRoot
      ? undefined
      : "hidden site robots.txt missing Disallow: /";
  }

  if (disallowsRoot) {
    return "public site robots.txt unexpectedly blocks crawling with Disallow: /";
  }

  const allowsCrawling =
    /^\s*allow:\s*\/\s*$/imu.test(body) || /^\s*disallow:\s*$/imu.test(body);
  if (!allowsCrawling) {
    return "public site robots.txt missing Allow: / (or empty Disallow:)";
  }

  if (target.sitemapPath !== undefined) {
    const expectedSitemapUrl =
      target.expectedRobotsSitemapUrl ??
      `https://${target.host}${target.sitemapPath}`;
    if (!hasExpectedSitemapLine(body, expectedSitemapUrl)) {
      return `robots.txt missing Sitemap: ${expectedSitemapUrl}`;
    }
  }

  return undefined;
}

export async function checkRobots(
  target: SiteHealthTarget,
  fetchFn: SiteHealthFetch,
): Promise<SiteHealthCheckResult> {
  const url = `https://${target.host}/robots.txt`;
  try {
    const response = await fetchWithTimeout(fetchFn, url);
    const body = await response.text();
    if (response.status !== 200) {
      return result(
        "robots_ok",
        false,
        `GET ${url} returned ${String(response.status)}`,
      );
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("text/plain")) {
      return result(
        "robots_ok",
        false,
        `unexpected Content-Type for robots.txt (${contentType || "absent"})`,
      );
    }
    const bodyError = validateRobotsBody(target, body);
    return bodyError === undefined
      ? result("robots_ok", true, "200 text/plain robots.txt valid")
      : result("robots_ok", false, bodyError);
  } catch (error) {
    return result("robots_ok", false, `request failed: ${errorDetail(error)}`);
  }
}

export async function checkSitemap(
  target: SiteHealthTarget,
  sitemapPath: string,
  fetchFn: SiteHealthFetch,
): Promise<SiteHealthCheckResult> {
  const url = `https://${target.host}${sitemapPath}`;
  try {
    const response = await fetchWithTimeout(fetchFn, url);
    const body = await response.text();
    if (response.status !== 200) {
      return result(
        "sitemap_ok",
        false,
        `GET ${url} returned ${String(response.status)}`,
      );
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("xml")) {
      return result(
        "sitemap_ok",
        false,
        `unexpected Content-Type for sitemap (${contentType || "absent"})`,
      );
    }
    if (!/<(?:sitemapindex|urlset)\b/iu.test(body)) {
      return result(
        "sitemap_ok",
        false,
        "sitemap XML missing <sitemapindex> or <urlset> root element",
      );
    }
    return result(
      "sitemap_ok",
      true,
      `200 XML sitemap valid at ${sitemapPath}`,
    );
  } catch (error) {
    return result("sitemap_ok", false, `request failed: ${errorDetail(error)}`);
  }
}

export async function checkLlms(
  target: SiteHealthTarget,
  fetchFn: SiteHealthFetch,
): Promise<SiteHealthCheckResult> {
  const url = `https://${target.host}/llms.txt`;
  try {
    const response = await fetchWithTimeout(fetchFn, url);
    const body = await response.text();
    if (response.status !== 200) {
      return result(
        "llms_ok",
        false,
        `GET ${url} returned ${String(response.status)}`,
      );
    }
    if (body.trim().length === 0) {
      return result("llms_ok", false, "llms.txt returned empty body");
    }
    return result(
      "llms_ok",
      true,
      `200 non-empty llms.txt (${String(body.length)} chars)`,
    );
  } catch (error) {
    return result("llms_ok", false, `request failed: ${errorDetail(error)}`);
  }
}

export async function checkFavicon(
  target: SiteHealthTarget,
  fetchFn: SiteHealthFetch,
): Promise<SiteHealthCheckResult> {
  const url = `https://${target.host}/favicon.ico`;
  try {
    const response = await fetchWithTimeout(fetchFn, url);
    const bytes = await response.arrayBuffer();
    if (response.status !== 200) {
      return result(
        "favicon_ok",
        false,
        `GET ${url} returned ${String(response.status)}`,
      );
    }
    if (bytes.byteLength === 0) {
      return result("favicon_ok", false, "favicon.ico returned 0 bytes");
    }
    return result(
      "favicon_ok",
      true,
      `200 non-empty favicon.ico (${String(bytes.byteLength)} bytes)`,
    );
  } catch (error) {
    return result("favicon_ok", false, `request failed: ${errorDetail(error)}`);
  }
}

export async function checkNotFound(
  target: SiteHealthTarget,
  fetchFn: SiteHealthFetch,
): Promise<SiteHealthCheckResult> {
  const url = `https://${target.host}${NOT_FOUND_PROBE_PATH}`;
  try {
    const response = await fetchWithTimeout(fetchFn, url);
    await cancelBody(response);
    return response.status === 404
      ? result("not_found_ok", true, "404 Not Found")
      : result(
          "not_found_ok",
          false,
          `GET ${url} returned ${String(response.status)}, expected 404`,
        );
  } catch (error) {
    return result(
      "not_found_ok",
      false,
      `request failed: ${errorDetail(error)}`,
    );
  }
}

export async function checkWwwRedirect(
  target: SiteHealthTarget,
  fetchFn: SiteHealthFetch,
): Promise<SiteHealthCheckResult> {
  const url = `https://www.${target.host}/`;
  const expectedLocation = `https://${target.host}/`;
  try {
    const response = await fetchWithTimeout(fetchFn, url, "manual");
    await cancelBody(response);
    if (response.status !== 301) {
      return result(
        "www_redirect_ok",
        false,
        `GET ${url} returned ${String(response.status)}, expected 301`,
      );
    }
    const location = response.headers.get("location");
    return location === expectedLocation
      ? result("www_redirect_ok", true, `301 -> ${expectedLocation}`)
      : result(
          "www_redirect_ok",
          false,
          `Location was ${location ?? "absent"}, expected ${expectedLocation}`,
        );
  } catch (error) {
    return result(
      "www_redirect_ok",
      false,
      `request failed: ${errorDetail(error)}`,
    );
  }
}
