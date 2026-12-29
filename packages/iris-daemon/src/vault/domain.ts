import { parse as parseTld } from "tldts";

/** Curated first-party equivalent domain groups (bidirectional). */
const EQUIVALENT_DOMAIN_SETS: readonly ReadonlySet<string>[] = [
  new Set(["google.com", "youtube.com", "gmail.com"]),
  new Set(["microsoft.com", "microsoftonline.com", "live.com", "office.com"]),
  new Set(["shopify.com", "shop.app"]),
  new Set(["meta.com", "facebook.com", "instagram.com", "threads.net"]),
  new Set(["x.com", "twitter.com"]),
  new Set(["amazon.com"]),
  new Set(["github.com", "githubusercontent.com"]),
  new Set(["paypal.com", "venmo.com"]),
];

/**
 * Explicit payment-service-provider iframe origins allowed to receive
 * cross-origin credit-card fields inside an approved checkout tab.
 * Non-PSP iframes (chat widgets, ads, analytics) are strictly rejected.
 */
const ALLOWED_PSP_ORIGINS = new Set([
  "https://js.stripe.com",
  "https://elements.stripe.com",
  "https://checkout.stripe.com",
  "https://checkout.shopifycs.com",
  "https://cardfields.shopifycs.com",
  "https://assets.braintreegateway.com",
  "https://checkoutshopper-live.adyen.com",
  "https://checkoutshopper-test.adyen.com",
  "https://hostedfields.paypal.com",
  "https://web.squarecdn.com",
  "https://sandbox.web.squarecdn.com",
  "https://pci.checkout.com",
  "https://js.checkout.com",
  "https://pay.google.com",
]);

export function isAllowedTransportUrl(
  rawUrl: string,
  allowInsecureLocalhost = false,
): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return true;
    return (
      allowInsecureLocalhost &&
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

/**
 * Extract PSL registrable domain with `allowPrivateDomains: true` so multi-tenant
 * hosting suffixes (`evil.myshopify.com` vs `victim.myshopify.com`, `*.github.io`,
 * `*.vercel.app`) NEVER collapse to a shared registrable domain.
 */
export function extractRegistrableDomain(rawUrlOrHost: string): string | null {
  const trimmed = rawUrlOrHost.trim();
  if (trimmed.length === 0) return null;
  let host: string;
  try {
    host = trimmed.includes("://")
      ? new URL(trimmed).hostname.toLowerCase()
      : new URL(`https://${trimmed}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    return host;
  }
  const parsed = parseTld(host, { allowPrivateDomains: true });
  if (parsed.isIp === true) return host;
  if (parsed.domain !== null && parsed.domain.length > 0) return parsed.domain;
  if (parsed.hostname !== null && parsed.hostname.length > 0) {
    return parsed.hostname;
  }
  return null;
}

export function areEquivalentDomains(a: string, b: string): boolean {
  const domA = extractRegistrableDomain(a) ?? a.trim().toLowerCase();
  const domB = extractRegistrableDomain(b) ?? b.trim().toLowerCase();
  if (domA.length === 0 || domB.length === 0) return false;
  if (domA === domB) return true;
  return EQUIVALENT_DOMAIN_SETS.some(
    (group) => group.has(domA) && group.has(domB),
  );
}

export function isAllowedCardFrame(
  topUrl: string,
  frameUrl: string,
  allowInsecureLocalhost = false,
): boolean {
  if (!isAllowedTransportUrl(frameUrl, allowInsecureLocalhost)) return false;
  let topOrigin: string;
  let frameOrigin: string;
  let frameHost: string;
  try {
    topOrigin = new URL(topUrl).origin;
    const f = new URL(frameUrl);
    frameOrigin = f.origin;
    frameHost = f.hostname.toLowerCase();
  } catch {
    return false;
  }
  if (frameOrigin === topOrigin || ALLOWED_PSP_ORIGINS.has(frameOrigin)) {
    return true;
  }
  const topDom = extractRegistrableDomain(topUrl);
  const frameDom = extractRegistrableDomain(frameUrl);
  if (
    topDom !== null &&
    frameDom !== null &&
    areEquivalentDomains(topDom, frameDom)
  ) {
    return true;
  }
  return (
    allowInsecureLocalhost &&
    (frameHost === "127.0.0.1" || frameHost === "localhost")
  );
}

export function maskUsername(username: string): string {
  const trimmed = username.trim();
  if (trimmed.length === 0) return "(no username)";
  const atIdx = trimmed.indexOf("@");
  if (atIdx > 0) {
    const local = trimmed.slice(0, atIdx);
    const domain = trimmed.slice(atIdx + 1);
    const head = local.slice(0, Math.min(2, local.length));
    return `${head}***@${domain}`;
  }
  if (trimmed.length <= 2) return `${trimmed[0] ?? "*"}***`;
  return `${trimmed.slice(0, 2)}***`;
}

export function maskCardHint(
  brand: string | undefined,
  number: string,
): string {
  const digits = number.replaceAll(/\D/gu, "");
  const last4 = digits.length >= 4 ? digits.slice(-4) : "****";
  const label = (brand ?? "Card").trim() || "Card";
  return `${label} •••• ${last4}`;
}

export function parseOpExpiry(raw: string): {
  readonly expMonth: string;
  readonly expYear: string;
} {
  const digits = raw.replaceAll(/\D/gu, "");
  if (digits.length === 6) {
    // 1Password MONTH_YEAR format: YYYYMM (e.g. "202805")
    return { expYear: digits.slice(0, 4), expMonth: digits.slice(4, 6) };
  }
  const slash = /^(\d{1,2})\s*\/\s*(\d{2,4})$/u.exec(raw.trim());
  if (slash?.[1] !== undefined && slash[2] !== undefined) {
    const month = slash[1].padStart(2, "0");
    const year = slash[2].length === 2 ? `20${slash[2]}` : slash[2];
    return { expMonth: month, expYear: year };
  }
  return { expMonth: "", expYear: "" };
}
