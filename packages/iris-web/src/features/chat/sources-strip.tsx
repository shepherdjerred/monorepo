import type { SourceUrlPart } from "@shepherdjerred/iris-protocol/messages";
import { ChevronDown, ExternalLink, Globe, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  groupSourcesByDomain,
  type SourceDomainGroup,
} from "#src/features/chat/format/source-labels.ts";
import { useIsMobileViewport } from "#src/features/mobile/mobile-hooks.ts";
import { runSyncViewTransition } from "#src/sync/view-transitions.ts";

const MAX_INITIAL_DOMAINS = 3;
const SOURCES_VT = { types: ["sources-toggle"] } as const;

function DomainMonogram({ domain }: { readonly domain: string }) {
  const [failedDomain, setFailedDomain] = useState<string | null>(null);
  const showFavicon = failedDomain !== domain && domain.includes(".");
  if (showFavicon) {
    return (
      <img
        src={`/api/favicon?domain=${encodeURIComponent(domain)}`}
        alt=""
        width={15}
        height={15}
        loading="lazy"
        decoding="async"
        className="iris-source-favicon"
        onError={() => {
          setFailedDomain(domain);
        }}
      />
    );
  }
  let hash = 0;
  for (const ch of domain) {
    hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % 1_000_003;
  }
  const ch = /[a-z0-9]/iu.exec(domain)?.[0].toUpperCase();
  return (
    <span
      className="iris-source-monogram"
      data-tone={ch === undefined ? undefined : String(Math.abs(hash) % 6)}
      aria-hidden="true"
    >
      {ch ?? <Globe size={10} aria-hidden="true" />}
    </span>
  );
}

type ChipProps = {
  readonly group: SourceDomainGroup;
  readonly isOpen: boolean;
  readonly drawerId: string;
  readonly onToggle: (domain: string, trigger: HTMLButtonElement) => void;
};

function SourceGroupChip({ group, isOpen, drawerId, onToggle }: ChipProps) {
  if (group.items.length === 1) {
    const only = group.items[0];
    return only === undefined ? null : (
      <a
        href={only.href}
        target="_blank"
        rel="noopener noreferrer"
        className="iris-source-chip"
        data-iris-tooltip={only.href}
      >
        <DomainMonogram domain={group.domain} />
        <span className="iris-source-chip-text">{only.chipLabel}</span>
      </a>
    );
  }
  return (
    <button
      type="button"
      className="iris-source-chip iris-source-chip-btn"
      aria-expanded={isOpen}
      aria-controls={isOpen ? drawerId : undefined}
      onClick={(e) => {
        onToggle(group.domain, e.currentTarget);
      }}
    >
      <DomainMonogram domain={group.domain} />
      <span className="iris-source-chip-text">{group.domain}</span>
      <span className="iris-source-count">{group.items.length}</span>
      <ChevronDown
        size={11}
        aria-hidden="true"
        className="iris-source-chevron"
        data-open={isOpen ? "true" : "false"}
      />
    </button>
  );
}

type DrawerProps = {
  readonly drawerId: string;
  readonly group: SourceDomainGroup;
  readonly onClose: (restoreFocus: boolean) => void;
};

function SourceDomainDrawer({ drawerId, group, onClose }: DrawerProps) {
  const countLabel =
    group.items.length === 1
      ? "1 source"
      : `${String(group.items.length)} sources`;
  return (
    <div id={drawerId} className="iris-source-drawer">
      <div className="iris-source-drawer-header">
        <div className="iris-source-drawer-identity">
          <DomainMonogram domain={group.domain} />
          <span className="iris-source-drawer-domain">{group.domain}</span>
          <span className="iris-source-drawer-count">{countLabel}</span>
        </div>
        <button
          type="button"
          className="iris-source-drawer-close"
          aria-label={`Close ${group.domain} sources`}
          data-iris-tooltip="Close"
          onClick={() => {
            onClose(true);
          }}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      <ul className="iris-source-group-list" role="list">
        {group.items.map((item) => (
          <li key={item.id} className="iris-source-group-item">
            <a
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              className="iris-source-group-link"
              data-iris-tooltip={item.href}
            >
              <span className="iris-source-group-copy">
                <span className="iris-source-group-title">
                  {item.drawerLabel}
                </span>
                {item.drawerSubtitle === undefined ? null : (
                  <span className="iris-source-group-subtitle">
                    {item.drawerSubtitle}
                  </span>
                )}
              </span>
              <ExternalLink
                size={12}
                aria-hidden="true"
                className="iris-source-group-ext"
              />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SourcesStrip(props: {
  readonly sources: readonly SourceUrlPart[];
}) {
  const drawerId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const isMobile = useIsMobileViewport();
  const groups = useMemo(
    () => groupSourcesByDomain(props.sources),
    [props.sources],
  );
  const [expandedDomain, setExpandedDomain] = useState<string | null>(null);
  const [showAllDomains, setShowAllDomains] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);

  const closeDrawer = useCallback((restoreFocus: boolean) => {
    runSyncViewTransition(
      () => {
        setExpandedDomain(null);
      },
      restoreFocus
        ? { ...SOURCES_VT, focusTarget: () => triggerRef.current }
        : SOURCES_VT,
    );
  }, []);

  useEffect(() => {
    if (expandedDomain === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      closeDrawer(true);
    };
    const onDown = (e: PointerEvent) => {
      if (
        e.target instanceof Node &&
        wrapRef.current?.contains(e.target) === false
      ) {
        closeDrawer(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [expandedDomain, closeDrawer]);

  if (groups.length === 0) return null;

  const totalCount = groups.reduce((sum, g) => sum + g.items.length, 0);
  const showChips = !isMobile || mobileExpanded;
  const visibleGroups = showAllDomains
    ? groups
    : groups.slice(0, MAX_INITIAL_DOMAINS);
  const activeGroup =
    showChips && expandedDomain !== null
      ? groups.find((g) => g.domain === expandedDomain)
      : undefined;

  return (
    <div
      ref={wrapRef}
      className="iris-sources-wrap"
      role="group"
      aria-label="Cited web sources"
    >
      <div className="iris-sources-strip">
        {isMobile ? (
          <button
            type="button"
            className="iris-source-chip iris-source-chip-btn iris-sources-mobile-toggle"
            aria-expanded={mobileExpanded}
            onClick={() => {
              runSyncViewTransition(() => {
                if (mobileExpanded) {
                  setExpandedDomain(null);
                  setShowAllDomains(false);
                }
                setMobileExpanded((prev) => !prev);
              }, SOURCES_VT);
            }}
          >
            <Globe size={12} aria-hidden="true" />
            <span>Sources ({totalCount})</span>
            <ChevronDown
              size={11}
              aria-hidden="true"
              className="iris-source-chevron"
              data-open={mobileExpanded ? "true" : "false"}
            />
          </button>
        ) : (
          <span className="iris-sources-label">
            <Globe size={12} aria-hidden="true" /> Sources
          </span>
        )}
        {showChips
          ? visibleGroups.map((group) => (
              <SourceGroupChip
                key={group.domain}
                group={group}
                isOpen={expandedDomain === group.domain}
                drawerId={drawerId}
                onToggle={(domain, trigger) => {
                  triggerRef.current = trigger;
                  runSyncViewTransition(() => {
                    setExpandedDomain((prev) =>
                      prev === domain ? null : domain,
                    );
                  }, SOURCES_VT);
                }}
              />
            ))
          : null}
        {showChips && groups.length > MAX_INITIAL_DOMAINS ? (
          <button
            type="button"
            className="iris-source-chip iris-source-chip-btn iris-sources-toggle-btn"
            aria-expanded={showAllDomains}
            onClick={() => {
              const hiddenOpen =
                showAllDomains &&
                expandedDomain !== null &&
                !groups
                  .slice(0, MAX_INITIAL_DOMAINS)
                  .some((g) => g.domain === expandedDomain);
              runSyncViewTransition(() => {
                if (hiddenOpen) setExpandedDomain(null);
                setShowAllDomains((prev) => !prev);
              }, SOURCES_VT);
            }}
          >
            {showAllDomains
              ? "Show less"
              : `+${String(groups.length - visibleGroups.length)} more`}
          </button>
        ) : null}
      </div>
      {activeGroup === undefined ? null : (
        <SourceDomainDrawer
          drawerId={drawerId}
          group={activeGroup}
          onClose={closeDrawer}
        />
      )}
    </div>
  );
}
