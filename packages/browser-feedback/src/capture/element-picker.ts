import { z } from "zod";
import type {
  ElementContext,
  NetworkEntry,
  PageContext,
} from "#domain/schemas.ts";

const ResourceTimingSchema = z.object({
  name: z.string(),
  startTime: z.number(),
  duration: z.number(),
  initiatorType: z.string().optional(),
  responseStatus: z.number().optional(),
});

function escapeCssIdentifier(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replaceAll(/([^\w-])/gu, String.raw`\$1`);
}

function readTestId(element: Element): string | undefined {
  if (element instanceof HTMLElement) {
    const raw = element.dataset["testid"]?.trim();
    return raw !== undefined && raw.length > 0 ? raw : undefined;
  }
  return undefined;
}

function readTrimmedAttr(element: Element, name: string): string | undefined {
  const raw = element.getAttribute(name)?.trim();
  return raw !== undefined && raw.length > 0 ? raw : undefined;
}

export function buildElementSelector(element: Element): string {
  const testId = readTestId(element);
  if (testId !== undefined) {
    return `[data-testid="${escapeCssIdentifier(testId)}"]`;
  }
  if (element.id.trim().length > 0) {
    return `#${escapeCssIdentifier(element.id.trim())}`;
  }

  const segments: string[] = [];
  let current: Element | null = element;
  let depth = 0;
  while (current !== null && depth < 5) {
    const tag = current.tagName.toLowerCase();
    if (tag === "html" || tag === "body") {
      segments.unshift(tag);
      break;
    }
    if (current.id.trim().length > 0) {
      segments.unshift(`#${escapeCssIdentifier(current.id.trim())}`);
      break;
    }
    const parent: Element | null = current.parentElement;
    let nth = "";
    if (parent !== null) {
      const siblings = [...parent.children].filter(
        (child) => child.tagName === current?.tagName,
      );
      if (siblings.length > 1) {
        const idx = siblings.indexOf(current) + 1;
        nth = `:nth-of-type(${String(idx)})`;
      }
    }
    const stableClasses = [...current.classList]
      .filter(
        (name) => name.length > 0 && name.length <= 32 && !/\d{4,}/u.test(name),
      )
      .slice(0, 2)
      .map((name) => `.${escapeCssIdentifier(name)}`)
      .join("");
    segments.unshift(`${tag}${stableClasses}${nth}`);
    current = parent;
    depth += 1;
  }
  return segments.join(" > ");
}

export function extractElementContext(
  element: Element,
  clickPoint?: { readonly x: number; readonly y: number },
): ElementContext {
  const rect = element.getBoundingClientRect();
  const rawText = element.textContent.replaceAll(/\s+/gu, " ").trim();
  const textSnippet = rawText.length > 0 ? rawText.slice(0, 160) : undefined;
  const id = element.id.trim().length > 0 ? element.id.trim() : undefined;
  const testId = readTestId(element);
  const role = readTrimmedAttr(element, "role");
  const ariaLabel = readTrimmedAttr(element, "aria-label");

  return {
    selector: buildElementSelector(element),
    tagName: element.tagName.toLowerCase(),
    ...(id === undefined ? {} : { id }),
    ...(testId === undefined ? {} : { testId }),
    ...(role === undefined ? {} : { role }),
    ...(ariaLabel === undefined ? {} : { ariaLabel }),
    ...(textSnippet === undefined ? {} : { textSnippet }),
    rect: {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    ...(clickPoint === undefined ? {} : { clickPoint }),
  };
}

export function collectPageContext(
  clickedElement?: ElementContext,
): PageContext {
  const dark =
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-color-scheme: dark)").matches;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  return {
    url: globalThis.location.href,
    title: document.title,
    viewport: {
      width: globalThis.innerWidth,
      height: globalThis.innerHeight,
    },
    devicePixelRatio: globalThis.devicePixelRatio || 1,
    scroll: {
      x: Math.round(globalThis.scrollX),
      y: Math.round(globalThis.scrollY),
    },
    userAgent: navigator.userAgent,
    colorScheme: dark ? "dark" : "light",
    timezone,
    capturedAt: new Date().toISOString(),
    ...(clickedElement === undefined ? {} : { clickedElement }),
  };
}

export function collectPerformanceNetworkEntries(): NetworkEntry[] {
  if (
    typeof performance === "undefined" ||
    typeof performance.getEntriesByType !== "function"
  ) {
    return [];
  }
  const originMs = performance.timeOrigin;
  const rawEntries = performance.getEntriesByType("resource").slice(-150);
  const results: NetworkEntry[] = [];
  for (const [index, raw] of rawEntries.entries()) {
    const parsed = ResourceTimingSchema.safeParse(raw);
    if (!parsed.success) continue;
    const entry = parsed.data;
    const status =
      entry.responseStatus !== undefined && entry.responseStatus > 0
        ? entry.responseStatus
        : null;
    results.push({
      id: `perf-${String(index)}`,
      timestamp: new Date(originMs + entry.startTime).toISOString(),
      url: entry.name,
      method: "GET",
      statusCode: status,
      type:
        entry.initiatorType !== undefined && entry.initiatorType.length > 0
          ? entry.initiatorType
          : "resource",
      durationMs: Math.round(entry.duration),
      failed: status !== null && status >= 400,
      source: "performance",
    });
  }
  return results;
}
