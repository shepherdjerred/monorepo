import type { SourceUrlPart } from "@shepherdjerred/iris-protocol/messages";
import {
  isValidElement,
  useId,
  useRef,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  supportsInterestFor,
  supportsNativePopover,
  useCitationCardPopover,
} from "#src/markdown/citation-popover.ts";

export type CitationEntry = {
  readonly href: string;
  readonly domain: string;
  readonly title: string;
};

type AnchorStyle = CSSProperties & {
  readonly anchorName?: string;
  readonly positionAnchor?: string;
};

const TRACKING_PARAM_RE = /^(?:utm_|fbclid$|gclid$|mc_cid$|mc_eid$|ref_src$)/iu;
const MAX_PATH_LEN = 64;
const EMPTY_CITATION_MAP: ReadonlyMap<string, CitationEntry> = new Map();

export function normalizeCitationUrl(rawHref: string): string {
  const trimmed = rawHref.trim();
  if (trimmed === "") return "";
  try {
    const parsed = new URL(trimmed);
    parsed.hash = "";
    const toDelete: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      if (TRACKING_PARAM_RE.test(key)) toDelete.push(key);
    }
    for (const key of toDelete) parsed.searchParams.delete(key);
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
      parsed.pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

export function buildCitationMap(
  sources: readonly SourceUrlPart[] | undefined,
): ReadonlyMap<string, CitationEntry> {
  if (sources === undefined || sources.length === 0) {
    return EMPTY_CITATION_MAP;
  }

  const map = new Map<string, CitationEntry>();
  for (const source of sources) {
    const trimmedUrl = source.url.trim();
    let parsed: URL;
    try {
      parsed = new URL(trimmedUrl);
    } catch {
      continue;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      continue;
    }
    const normalized = normalizeCitationUrl(parsed.toString());
    if (map.has(normalized)) continue;

    const domain = parsed.hostname.toLowerCase().replace(/^www\./u, "");
    const rawTitle = source.title?.trim();
    const title = rawTitle !== undefined && rawTitle !== "" ? rawTitle : domain;
    map.set(normalized, { href: normalized, domain, title });
  }
  return map;
}

function extractLinkText(children: unknown): string {
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map((child) => extractLinkText(child)).join("");
  }
  if (isValidElement<{ readonly children?: ReactNode }>(children)) {
    return extractLinkText(children.props.children);
  }
  return "";
}

function formatCompactPath(href: string): string {
  try {
    const parsed = new URL(href);
    let path = parsed.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep raw pathname when percent-encoding is malformed.
    }
    const full = `${path}${parsed.search}`;
    if (full === "") return "/";
    return full.length > MAX_PATH_LEN
      ? `${full.slice(0, MAX_PATH_LEN - 3)}…`
      : full;
  } catch {
    return href.length > MAX_PATH_LEN
      ? `${href.slice(0, MAX_PATH_LEN - 3)}…`
      : href;
  }
}

export function CitationLinkView({
  safeHref,
  entry,
  children,
  popoverId,
  anchorToken,
  hasPopover,
  useFallbackTimers,
  triggerRef,
  cardRef,
  onShow,
  onCancelHide,
  onHide,
  onClick,
}: {
  readonly safeHref: string;
  readonly entry: CitationEntry;
  readonly children: ReactNode;
  readonly popoverId: string;
  readonly anchorToken: string;
  readonly hasPopover: boolean;
  readonly useFallbackTimers: boolean;
  readonly triggerRef?: RefObject<HTMLAnchorElement | null>;
  readonly cardRef?: RefObject<HTMLSpanElement | null>;
  readonly onShow?: () => void;
  readonly onCancelHide?: () => void;
  readonly onHide?: () => void;
  readonly onClick?: () => void;
}): ReactNode {
  const linkText = extractLinkText(children).trim();
  const isRawUrlText =
    linkText === "" ||
    linkText === safeHref ||
    linkText.startsWith("https://") ||
    linkText.startsWith("http://");
  const isDomainOnlyText =
    linkText.toLowerCase().replace(/^www\./u, "") ===
    entry.domain.toLowerCase();

  const showTitle =
    entry.title.trim() !== "" &&
    entry.title.trim().toLowerCase() !== entry.domain.toLowerCase();
  const compactPath = formatCompactPath(entry.href);

  const triggerStyle: AnchorStyle = { anchorName: anchorToken };
  const cardStyle: AnchorStyle = { positionAnchor: anchorToken };
  const interestAttrs: Readonly<Record<string, string>> = {
    interestfor: popoverId,
  };

  return (
    <>
      <a
        ref={triggerRef}
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        className="iris-cite-chip"
        aria-describedby={popoverId}
        style={triggerStyle}
        {...interestAttrs}
        onMouseEnter={useFallbackTimers ? onShow : undefined}
        onMouseLeave={useFallbackTimers ? onHide : undefined}
        onFocus={useFallbackTimers ? onShow : undefined}
        onBlur={useFallbackTimers ? onHide : undefined}
        onClick={onClick}
      >
        {isRawUrlText ? (
          <span className="iris-cite-domain">{entry.domain}</span>
        ) : isDomainOnlyText ? (
          <span className="iris-cite-domain">{children}</span>
        ) : (
          <>
            <span className="iris-cite-label">{children}</span>{" "}
            <span className="iris-cite-domain">{entry.domain}</span>
          </>
        )}
      </a>
      <span
        ref={cardRef}
        id={popoverId}
        role="tooltip"
        popover="hint"
        hidden={!hasPopover}
        className="iris-cite-card"
        style={cardStyle}
        onMouseEnter={useFallbackTimers ? onCancelHide : undefined}
        onMouseLeave={useFallbackTimers ? onHide : undefined}
      >
        <span className="iris-cite-card-domain">{entry.domain}</span>{" "}
        {showTitle ? (
          <>
            <span className="iris-cite-card-title">{entry.title}</span>{" "}
          </>
        ) : null}
        <span className="iris-cite-card-path">{compactPath}</span>
      </span>
    </>
  );
}

export function CitationLink({
  safeHref,
  entry,
  children,
}: {
  readonly safeHref: string;
  readonly entry: CitationEntry;
  readonly children: ReactNode;
}): ReactNode {
  const cleanId = useId().replaceAll(/[^\w-]/gu, "");
  const popoverId = `iris-cite-${cleanId}`;
  const anchorToken = `--iris-cite-${cleanId}`;
  const triggerRef = useRef<HTMLAnchorElement>(null);
  const cardRef = useRef<HTMLSpanElement>(null);
  const { scheduleShow, cancelHide, scheduleHide, hideNow } =
    useCitationCardPopover(triggerRef, cardRef);

  return (
    <CitationLinkView
      safeHref={safeHref}
      entry={entry}
      popoverId={popoverId}
      anchorToken={anchorToken}
      hasPopover={supportsNativePopover()}
      useFallbackTimers={!supportsInterestFor()}
      triggerRef={triggerRef}
      cardRef={cardRef}
      onShow={scheduleShow}
      onCancelHide={cancelHide}
      onHide={scheduleHide}
      onClick={hideNow}
    >
      {children}
    </CitationLinkView>
  );
}
