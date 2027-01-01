import type { ActiveBranchEntry } from "@shepherdjerred/iris-protocol/branch";
import type { ModelOption } from "@shepherdjerred/iris-protocol/sessions";
import { Link } from "@tanstack/react-router";
import {
  ArrowUpRight,
  Bookmark,
  GitFork,
  MoreHorizontal,
  Quote,
} from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import { formatActivityDuration } from "#src/features/chat/format/tool-format.ts";
import { useIsMobileViewport } from "#src/features/mobile/mobile-hooks.ts";
import { useLiveSheetDrag } from "#src/features/mobile/use-sheet-drag.ts";
import {
  closeAnimatedPopover,
  useMenuKeyboardAndToggle,
} from "#src/features/shell/menu-hooks.tsx";

const formatCompactCount = (n: number): string =>
  n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
type MsgMeta = NonNullable<ActiveBranchEntry["message"]["metadata"]>;
const resolveModelLabel = (
  id: string | undefined,
  models: readonly ModelOption[],
): string | null =>
  id === undefined
    ? null
    : (models.find((m) => m.id === id)?.displayName ?? id);
type TelemetryStat = {
  readonly label: string;
  readonly value: string;
  readonly sub?: string;
};
function buildCostStat(metadata: MsgMeta): TelemetryStat | null {
  if (metadata.costUsd === undefined || metadata.costUsd <= 0) return null;
  const modeLabel = metadata.billingMode === "subscription" ? "Sub" : "API";
  return {
    label: "Cost",
    value: `$${metadata.costUsd.toFixed(4)}`,
    sub: metadata.xlSurcharge === true ? `${modeLabel} · XL tier` : modeLabel,
  };
}

function buildTelemetryStats(metadata: MsgMeta): readonly TelemetryStat[] {
  const stats: TelemetryStat[] = [];
  const inputTokens = metadata.inputTokens ?? 0;
  if (inputTokens > 0) {
    const cached = metadata.cachedInputTokens ?? 0;
    const pct =
      cached > 0 ? Math.min(100, Math.round((cached / inputTokens) * 100)) : 0;
    stats.push({
      label: "Input",
      value: formatCompactCount(inputTokens),
      ...(pct >= 5 ? { sub: `${String(pct)}% cached` } : {}),
    });
  }
  const outputTokens = metadata.outputTokens ?? 0;
  if (outputTokens > 0) {
    const thinking = metadata.reasoningTokens ?? 0;
    stats.push({
      label: "Output",
      value: formatCompactCount(outputTokens),
      ...(thinking > 0
        ? { sub: `${formatCompactCount(thinking)} thinking` }
        : {}),
    });
  }
  const costStat = buildCostStat(metadata);
  if (costStat !== null) stats.push(costStat);
  if (metadata.durationMs !== undefined && metadata.durationMs > 0) {
    stats.push({
      label: "Time",
      value: formatActivityDuration(metadata.durationMs),
    });
  }
  return stats;
}

function TurnTelemetryCard({
  metadata,
  models,
}: {
  readonly metadata: ActiveBranchEntry["message"]["metadata"];
  readonly models: readonly ModelOption[];
}) {
  if (metadata === undefined) return null;
  const modelLabel = resolveModelLabel(metadata.modelId, models);
  const stats = buildTelemetryStats(metadata);
  if (modelLabel === null && stats.length === 0) return null;

  return (
    <div className="iris-telemetry-card">
      {modelLabel === null ? null : (
        <div className="iris-telemetry-head">
          <span className="iris-telemetry-model">{modelLabel}</span>
          <span className="iris-telemetry-badges">
            <span className="iris-telemetry-effort">
              {metadata.billingMode === "subscription" ? "Sub" : "API"}
            </span>
            {metadata.xlSurcharge === true ? (
              <span className="iris-telemetry-effort iris-telemetry-warn">
                XL
              </span>
            ) : null}
            {metadata.contextEditedByModel === true ? (
              <span className="iris-telemetry-effort">Self-curated</span>
            ) : null}
            {metadata.reasoningEffort === undefined ? null : (
              <span className="iris-telemetry-effort">
                {metadata.reasoningEffort}
              </span>
            )}
          </span>
        </div>
      )}
      {stats.length === 0 ? null : (
        <dl className="iris-telemetry-grid">
          {stats.map((stat) => (
            <div key={stat.label} className="iris-telemetry-stat">
              <dt>{stat.label}</dt>
              <dd>
                <span>{stat.value}</span>
                {stat.sub === undefined ? null : (
                  <span className="iris-telemetry-sub">{stat.sub}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export function AssistantStatusBadges({
  message,
}: {
  readonly message: ActiveBranchEntry["message"];
}) {
  const pills: string[] = [];
  if (message.metadata?.compacted === true) pills.push("Compacted");
  if (message.metadata?.contextEditedByModel === true)
    pills.push("Self-curated");
  if (message.status === "aborted") pills.push("Stopped");
  if (message.status === "error") pills.push("Error");
  if (pills.length === 0) return null;
  return (
    <div className="iris-message-meta">
      {pills.map((label) => (
        <span key={label} className="iris-pill">
          {label}
        </span>
      ))}
    </div>
  );
}

function extractEntryText(entry: ActiveBranchEntry): string {
  return entry.message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n\n")
    .trim();
}

function extractMessageQuoteText(entry: ActiveBranchEntry): string {
  const sel = globalThis.getSelection()?.toString().trim() ?? "";
  return sel.length >= 6 ? sel : extractEntryText(entry).slice(0, 220).trim();
}

const MOBILE_SHEET_QUERY = "(max-width: 640px)";
const clampOffset = (pref: number, ext: number, sz: number): number =>
  Math.round(Math.min(Math.max(8, pref), Math.max(8, ext - sz - 8)));

function positionDownMenu(t: HTMLButtonElement, pop: HTMLDivElement): void {
  if (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia(MOBILE_SHEET_QUERY).matches
  ) {
    pop.style.left = "";
    pop.style.top = "";
    return;
  }
  if (CSS.supports("position-area: block-end")) return;
  const b = t.getBoundingClientRect();
  pop.style.left = `${String(clampOffset(b.left, globalThis.innerWidth, pop.offsetWidth || 240))}px`;
  pop.style.top = `${String(clampOffset(b.bottom + 6, globalThis.innerHeight, pop.offsetHeight || 220))}px`;
}

type SharedMoreMenuProps = {
  readonly entry: ActiveBranchEntry;
  readonly onForkTopic: (messageId: string) => void;
  readonly onQuoteMessage?: ((text: string) => void) | undefined;
};

function MessageMoreMenuActions(
  props: SharedMoreMenuProps & { readonly onClose: () => void },
) {
  const { message } = props.entry;
  const { onQuoteMessage } = props;
  const promotedId = message.metadata?.promotedToSessionId;
  const promotedTitle = message.metadata?.promotedToTitle ?? "Branched chat";
  return (
    <>
      {onQuoteMessage === undefined ? null : (
        <button
          type="button"
          className="iris-menu-item"
          onClick={() => {
            const quoteText = extractMessageQuoteText(props.entry);
            props.onClose();
            if (quoteText !== "") onQuoteMessage(quoteText);
          }}
        >
          <Quote size={14} aria-hidden="true" />
          <span>Quote in reply</span>
        </button>
      )}
      {promotedId === undefined ? (
        <button
          type="button"
          className="iris-menu-item"
          onClick={() => {
            props.onClose();
            props.onForkTopic(message.id);
          }}
        >
          <GitFork size={14} aria-hidden="true" />
          <span>Branch in new chat</span>
        </button>
      ) : (
        <Link
          to="/c/$sessionId"
          params={{ sessionId: promotedId }}
          className="iris-menu-item"
          onClick={props.onClose}
        >
          <ArrowUpRight size={14} aria-hidden="true" />
          <span>Open {promotedTitle}</span>
        </Link>
      )}
    </>
  );
}

type MoreMenuProps = SharedMoreMenuProps & {
  readonly models: readonly ModelOption[];
  readonly onMarkUnread: (seq: number) => void;
};

export function MessageMoreMenu({
  models,
  onMarkUnread,
  ...actionProps
}: MoreMenuProps) {
  const reactId = useId();
  const triggerId = `iris-msg-more-btn-${reactId}`;
  const menuId = `iris-msg-more-menu-${reactId}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const enterOnOpenRef = useRef(false);
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobileViewport();
  const onFallbackPosition = useCallback(() => {
    if (triggerRef.current !== null && popoverRef.current !== null)
      positionDownMenu(triggerRef.current, popoverRef.current);
  }, []);
  useMenuKeyboardAndToggle({
    popoverRef,
    groupRef,
    enterOnOpenRef,
    onOpenChange: setOpen,
    onFallbackPosition,
  });
  const closeMenu = () => {
    closeAnimatedPopover(popoverRef.current);
  };
  const dragProps = useLiveSheetDrag({
    sheetRef: popoverRef,
    onClose: closeMenu,
    enabled: isMobile,
  });
  const { message } = actionProps.entry;
  const hasTelemetry =
    message.metadata !== undefined &&
    (message.metadata.modelId !== undefined ||
      buildTelemetryStats(message.metadata).length > 0);
  const hasInvokers =
    typeof HTMLButtonElement !== "undefined" &&
    "commandForElement" in HTMLButtonElement.prototype;
  const triggerAttrs: Record<string, string> = hasInvokers
    ? { commandfor: menuId, command: "toggle-popover" }
    : {};
  const groupAttrs: Record<string, string> = { focusgroup: "menu nomemory" };
  const onToggleClick = () => {
    const pop = popoverRef.current;
    if (hasInvokers || pop === null) return;
    if (pop.matches(":popover-open")) closeAnimatedPopover(pop);
    else pop.showPopover();
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className="iris-icon-btn"
        aria-label="More message actions and details"
        data-iris-tooltip="Details & actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={onToggleClick}
        {...triggerAttrs}
      >
        <MoreHorizontal size={15} aria-hidden="true" />
      </button>
      <div
        ref={popoverRef}
        id={menuId}
        popover="auto"
        className="iris-menu-pop iris-more-menu-pop"
      >
        <div className="iris-sheet-grabber-bar" {...dragProps}>
          <span className="iris-sheet-grabber" aria-hidden="true" />
        </div>
        <div
          ref={groupRef}
          className="iris-menu-list"
          aria-labelledby={triggerId}
          {...groupAttrs}
        >
          <TurnTelemetryCard metadata={message.metadata} models={models} />
          {hasTelemetry ? (
            <hr aria-hidden="true" className="iris-menu-sep" />
          ) : null}
          <MessageMoreMenuActions {...actionProps} onClose={closeMenu} />
          {message.seq === null ? null : (
            <button
              type="button"
              className="iris-menu-item"
              onClick={() => {
                closeMenu();
                onMarkUnread(Math.max(0, (message.seq ?? 1) - 1));
              }}
            >
              <Bookmark size={14} aria-hidden="true" />
              <span>Mark unread from here</span>
            </button>
          )}
        </div>
      </div>
    </>
  );
}
