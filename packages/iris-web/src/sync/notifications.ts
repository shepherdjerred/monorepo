export const NOTIFICATIONS_STORAGE_KEY = "iris.notificationsEnabled";

const FAVICON_ELEMENT_ID = "iris-favicon";
const DEFAULT_FAVICON_HREF = "/favicon.svg";
const DEFAULT_FAVICON_TYPE = "image/svg+xml";
const TERRACOTTA = "#c45a3c";
const IVORY = "#fbfaf6";
const HAIRLINE = "#e7e3d9";

let cachedBadgedFaviconUrl: string | null = null;

export function isNotificationApiSupported(): boolean {
  return (
    "Notification" in globalThis &&
    typeof globalThis.Notification === "function"
  );
}

export function getNotificationPermission():
  | NotificationPermission
  | "unsupported" {
  if (!isNotificationApiSupported()) return "unsupported";
  return globalThis.Notification.permission;
}

export function getNotificationsEnabled(): boolean {
  try {
    return localStorage.getItem(NOTIFICATIONS_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setNotificationsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(NOTIFICATIONS_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage restrictions.
  }
}

export async function requestNotificationPermission(): Promise<
  NotificationPermission | "unsupported"
> {
  if (!isNotificationApiSupported()) return "unsupported";
  const current = globalThis.Notification.permission;
  if (current === "granted" || current === "denied") return current;
  try {
    return await globalThis.Notification.requestPermission();
  } catch {
    return globalThis.Notification.permission;
  }
}

export function maybeNotifyBackgroundEvent(input: {
  readonly title: string;
  readonly body: string;
  readonly tag?: string;
  readonly onFocus?: () => void;
}): void {
  if (!isNotificationApiSupported()) return;
  if (!getNotificationsEnabled()) return;
  if (globalThis.Notification.permission !== "granted") return;
  if (typeof document === "undefined" || !document.hidden) return;

  try {
    const notification = new globalThis.Notification(input.title, {
      body: input.body,
      icon: "/icon-192.png",
      ...(input.tag === undefined ? {} : { tag: input.tag }),
    });
    notification.addEventListener("click", () => {
      globalThis.focus();
      input.onFocus?.();
      notification.close();
    });
  } catch {
    // Ignore notification delivery errors in restricted browser contexts.
  }
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly radius: number;
  },
): void {
  const { x, y, width, height, radius } = rect;
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

function renderBadgedFaviconDataUrl(): string | null {
  if (cachedBadgedFaviconUrl !== null) return cachedBadgedFaviconUrl;
  if (typeof document === "undefined") return null;

  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;

  traceRoundedRect(ctx, { x: 1, y: 1, width: 62, height: 62, radius: 15 });
  ctx.fillStyle = IVORY;
  ctx.fill();
  ctx.strokeStyle = HAIRLINE;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.save();
  ctx.translate(32, 32);
  ctx.scale(2.4, 2.4);
  ctx.translate(-12, -12);

  ctx.beginPath();
  ctx.moveTo(2.5, 12);
  ctx.bezierCurveTo(5.2, 7.2, 8.4, 5, 12, 5);
  ctx.bezierCurveTo(15.6, 5, 18.8, 7.2, 21.5, 12);
  ctx.bezierCurveTo(18.8, 16.8, 15.6, 19, 12, 19);
  ctx.bezierCurveTo(8.4, 19, 5.2, 16.8, 2.5, 12);
  ctx.closePath();
  ctx.strokeStyle = TERRACOTTA;
  ctx.lineWidth = 1.75;
  ctx.lineJoin = "round";
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(12, 12, 3.4, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(12, 12, 1.2, 0, Math.PI * 2);
  ctx.fillStyle = TERRACOTTA;
  ctx.fill();
  ctx.restore();

  ctx.beginPath();
  ctx.arc(50, 14, 13, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(50, 14, 9.5, 0, Math.PI * 2);
  ctx.fillStyle = TERRACOTTA;
  ctx.fill();

  const dataUrl = canvas.toDataURL("image/png");
  if (dataUrl === "") return null;
  cachedBadgedFaviconUrl = dataUrl;
  return dataUrl;
}

export function updateFaviconBadge(badgeCount: number): void {
  if (typeof document === "undefined") return;
  const link = document.querySelector<HTMLLinkElement>(
    `#${FAVICON_ELEMENT_ID}`,
  );
  if (link === null) return;

  if (badgeCount <= 0) {
    if (link.getAttribute("href") !== DEFAULT_FAVICON_HREF) {
      link.type = DEFAULT_FAVICON_TYPE;
      link.href = DEFAULT_FAVICON_HREF;
    }
    return;
  }

  const badgedUrl = renderBadgedFaviconDataUrl();
  if (badgedUrl !== null && link.getAttribute("href") !== badgedUrl) {
    link.type = "image/png";
    link.href = badgedUrl;
  }
}
