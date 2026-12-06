export type DeviceType = "desktop" | "mobile" | "tablet";

export type ParsedUserAgent = {
  readonly browser: string | null;
  readonly os: string | null;
  readonly deviceType: DeviceType | null;
};

function detectBrowser(ua: string): string {
  if (/Edg(?:A|iOS)?\//u.test(ua)) return "Edge";
  if (/OPR\/|Opera/u.test(ua)) return "Opera";
  if (ua.includes("SamsungBrowser/")) return "Samsung Internet";
  if (ua.includes("Brave")) return "Brave";
  if (ua.includes("Vivaldi/")) return "Vivaldi";
  if (/Firefox\/|FxiOS\//u.test(ua)) return "Firefox";
  if (/CriOS\/|Chrome\//u.test(ua)) return "Chrome";
  if (ua.includes("Safari/")) return "Safari";
  return "Other";
}

function detectOs(ua: string): string {
  if (/iPhone|iPad|iPod/u.test(ua)) return "iOS";
  if (ua.includes("Android")) return "Android";
  if (ua.includes("CrOS")) return "ChromeOS";
  if (ua.includes("Windows NT")) return "Windows";
  if (/Mac OS X|Macintosh/u.test(ua)) return "macOS";
  if (ua.includes("Linux")) return "Linux";
  return "Other";
}

function detectDeviceType(ua: string): DeviceType {
  if (/iPad|Tablet|PlayBook|Silk/u.test(ua)) return "tablet";
  if (ua.includes("Android") && !ua.includes("Mobile")) return "tablet";
  if (/iPhone|iPod|Mobile|Windows Phone|BlackBerry|Opera Mini/u.test(ua)) {
    return "mobile";
  }
  return "desktop";
}

/** Lightweight, deterministic User-Agent parser with zero external dependencies. */
export function parseUserAgent(
  userAgent: string | null | undefined,
): ParsedUserAgent {
  if (userAgent === null || userAgent === undefined) {
    return { browser: null, os: null, deviceType: null };
  }
  const trimmed = userAgent.trim();
  if (trimmed.length === 0) {
    return { browser: null, os: null, deviceType: null };
  }
  return {
    browser: detectBrowser(trimmed),
    os: detectOs(trimmed),
    deviceType: detectDeviceType(trimmed),
  };
}
