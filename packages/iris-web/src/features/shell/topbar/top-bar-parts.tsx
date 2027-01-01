import type { IrisProviderLimits } from "@shepherdjerred/iris-protocol/provider-limits";
import type { SessionMeta, Tag } from "@shepherdjerred/iris-protocol/sessions";
import { CheckCheck, Gauge, Globe, Tag as TagIcon } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";
import { deriveTopBarBudgetAlert } from "#src/features/shell/provider-limits.ts";
import type { HeartbeatLiveState } from "#src/features/shell/shell-actions-context.tsx";
import { tagColorStyle } from "#src/features/shell/tags/sidebar-tags-bar.tsx";
import { SessionWorkbenchButtons } from "#src/features/workbench/session-workbench-buttons.tsx";
import { WorkspaceFilesButton } from "#src/features/workbench/workspace-files-button.tsx";

export type TopBarProps = {
  readonly activeSessionId: string;
  readonly pageTitle: string;
  readonly activeTopic: SessionMeta | undefined;
  readonly tags: readonly Tag[];
  readonly activeUnreadCount: number;
  readonly isEmptyTopic: boolean;
  readonly sidebarOpen: boolean;
  readonly sidebarCollapsed: boolean;
  readonly pendingCount: number;
  readonly browserTabCount: number;
  readonly contextTokens: number | null;
  readonly contextXlThreshold: number | null;
  readonly contextNearXl: boolean;
  readonly providerLimits?: IrisProviderLimits | undefined;
  readonly heartbeatLive?: HeartbeatLiveState | undefined;
  readonly onToggleSidebar: () => void;
  readonly onExpandSidebar: () => void;
  readonly onMarkActiveRead: () => void;
  readonly onOpenContext: (opts?: { readonly expandGlobal?: boolean }) => void;
  readonly onOpenApprovals: () => void;
  readonly onOpenPalette: () => void;
  readonly onNewChat: () => void;
  readonly chatActions: ChatActionHandlers;
};

export function TopBarHintButton(p: {
  readonly className?: string;
  readonly label: string;
  readonly hint: string;
  readonly useHint: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  const cls =
    p.className === undefined
      ? "iris-icon-btn"
      : `iris-icon-btn ${p.className}`;
  return (
    <button
      type="button"
      className={cls}
      aria-label={p.label}
      data-iris-tooltip={p.useHint ? p.hint : undefined}
      onClick={p.onClick}
    >
      {p.children}
    </button>
  );
}

function formatShortTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

function formatContextTooltip(
  tokens: number | null,
  xl: number | null,
): string {
  if (xl === null) {
    return "This chat usage · click for details & global budget";
  }
  return `This chat: ~${formatShortTokens(tokens ?? 0)} / ${formatShortTokens(xl)} std tier · click for details & global budget`;
}

export function TopBarContextButton({
  contextTokens: tokens,
  contextXlThreshold: xl,
  contextNearXl: nearXl,
  providerLimits,
  onOpenContext,
}: TopBarProps) {
  const budgetAlert = deriveTopBarBudgetAlert(providerLimits);
  const baseTip = formatContextTooltip(tokens, xl);
  const tooltip =
    budgetAlert === null ? baseTip : `${budgetAlert.tooltip} · ${baseTip}`;
  return (
    <button
      type="button"
      className="iris-quiet-btn iris-topbar-usage-btn"
      data-budget-tone={budgetAlert?.tone}
      data-iris-tooltip={tooltip}
      onClick={() => {
        onOpenContext({ expandGlobal: budgetAlert !== null });
      }}
    >
      <Gauge size={14} aria-hidden="true" />
      <span>Usage</span>
      {tokens !== null && tokens > 0 ? (
        <span className={nearXl ? "iris-pill iris-pill-warn" : "iris-pill"}>
          {formatShortTokens(tokens)}
          {xl === null ? "" : ` / ${formatShortTokens(xl)}`}
        </span>
      ) : null}
      {budgetAlert?.pillText !== undefined && budgetAlert.pillText !== null ? (
        <span
          className={
            budgetAlert.tone === "danger"
              ? "iris-pill iris-pill-danger"
              : "iris-pill iris-pill-warn"
          }
        >
          {budgetAlert.pillText}
        </span>
      ) : null}
    </button>
  );
}

export function TopBarTopicTags({
  topic,
  tags,
  onEditTags,
}: {
  readonly topic: SessionMeta;
  readonly tags: readonly Tag[];
  readonly onEditTags: (session: SessionMeta) => void;
}) {
  const assigned = useMemo(() => {
    const byId = new Map(tags.map((tag) => [tag.id, tag]));
    return topic.tagIds.flatMap((id) => {
      const tag = byId.get(id);
      return tag === undefined ? [] : [tag];
    });
  }, [tags, topic.tagIds]);

  return (
    <div className="iris-topbar-tags">
      {assigned.map((tag) => (
        <button
          key={tag.id}
          type="button"
          className="iris-tag-chip iris-topbar-tag-chip"
          style={tagColorStyle(tag.color)}
          data-iris-tooltip={`Tag: ${tag.name} · click to edit`}
          onClick={() => {
            onEditTags(topic);
          }}
        >
          <TagIcon size={10} className="iris-tag-glyph" aria-hidden="true" />
          <span className="iris-tag-chip-label">{tag.name}</span>
        </button>
      ))}
      <button
        type="button"
        className="iris-topbar-tag-add-btn"
        aria-label={`Edit tags for ${topic.title}`}
        data-iris-tooltip="Add or edit tags"
        onClick={() => {
          onEditTags(topic);
        }}
      >
        <TagIcon size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

export function TopBarStatusPills(
  props: TopBarProps & {
    readonly isMobile: boolean;
    readonly onOpenBrowserLive: () => void;
  },
) {
  const { activeUnreadCount: unread, browserTabCount } = props;
  const mobile = props.isMobile;
  return (
    <>
      {unread > 0 ? (
        <button
          type="button"
          className="iris-unread-pill-btn"
          aria-label={
            mobile ? `${String(unread)} unread — mark read` : undefined
          }
          data-iris-tooltip="Clear unread indicator"
          onClick={props.onMarkActiveRead}
        >
          <CheckCheck size={13} aria-hidden="true" />
          <span>
            {mobile ? String(unread) : `${String(unread)} unread · Mark read`}
          </span>
        </button>
      ) : null}
      <SessionWorkbenchButtons
        sessionId={props.activeSessionId}
        mobile={mobile}
      />
      <WorkspaceFilesButton sessionId={props.activeSessionId} mobile={mobile} />
      {browserTabCount > 0 ? (
        <button
          type="button"
          className="iris-quiet-btn iris-browser-live-btn"
          aria-label={mobile ? "Open live browser preview" : undefined}
          data-iris-tooltip="Open live browser preview"
          onClick={props.onOpenBrowserLive}
        >
          <Globe size={14} aria-hidden="true" />
          <span className="iris-browser-live-dot" aria-hidden="true" />
          {mobile ? null : <span>Browser</span>}
          {browserTabCount > 1 ? (
            <span className="iris-pill">{browserTabCount}</span>
          ) : null}
        </button>
      ) : null}
    </>
  );
}
