import { Tabs } from "@shepherdjerred/console-ui";
import {
  ExternalLinkIcon,
  GitCompareArrowsIcon,
  MessageCircleIcon,
} from "lucide-react";
import { RouterLink } from "@shepherdjerred/console-client";
import type {
  VersionSummary,
  VersionView,
} from "@shepherdjerred/artifacts/procedures";
import { FloatingNav } from "#client/shell/floating-nav.tsx";
import { formatAge } from "#client/lib/format.ts";
import type { PresetId } from "#client/viewers/types.ts";
import { displayBoardTitle } from "./inbox-table.tsx";
import type { BoardSibling } from "./focused-data.ts";
import { FocusedOptionSwitcher } from "./focused-option-switcher.tsx";

export const PRESET_OPTIONS: readonly { value: PresetId; label: string }[] = [
  { value: "mobile", label: "390" },
  { value: "tablet", label: "768" },
  { value: "desktop", label: "1440" },
  { value: "responsive", label: "Fit" },
];

export function defaultPreset(viewport: VersionSummary["viewport"]): PresetId {
  if (viewport === null) return "responsive";
  if (viewport.width >= 1200) return "desktop";
  return viewport.width >= 700 ? "tablet" : "mobile";
}

function buildFocusedMenu({
  versions,
  latest,
  shown,
  boardSlug,
  boardTitle,
  raw,
  onVersion,
  canDiff,
  onToggleDiff,
  siblings,
  siblingIndex = 0,
  onSelectSibling,
}: {
  readonly versions: readonly VersionSummary[];
  readonly latest: number | undefined;
  readonly shown: VersionSummary;
  readonly boardSlug: string;
  readonly boardTitle: string;
  readonly raw: string | null;
  readonly onVersion: (number: number) => void;
  readonly canDiff: boolean;
  readonly onToggleDiff?: (() => void) | undefined;
  readonly siblings?: readonly BoardSibling[] | undefined;
  readonly siblingIndex?: number | undefined;
  readonly onSelectSibling?: ((id: string) => void) | undefined;
}) {
  const items: {
    readonly key: string;
    readonly label: string;
    readonly to?: string;
    readonly onSelect?: () => void;
  }[] = versions.map((candidate) => ({
    key: `v${String(candidate.number)}`,
    label: `Version v${String(candidate.number)}${candidate.number === latest ? " (latest)" : ""}${candidate.number === shown.number ? ", shown" : ""}`,
    onSelect: () => {
      onVersion(candidate.number);
    },
  }));
  if (canDiff && onToggleDiff !== undefined) {
    items.push({
      key: "diff",
      label: "Toggle diff",
      onSelect: onToggleDiff,
    });
  }
  if (
    onSelectSibling !== undefined &&
    siblings !== undefined &&
    siblings.length > 1
  ) {
    const index = Math.max(0, siblingIndex);
    const prev = siblings[(index - 1 + siblings.length) % siblings.length];
    const next = siblings[(index + 1) % siblings.length];
    if (prev !== undefined) {
      items.push({
        key: "prev-option",
        label: "Previous option",
        onSelect: () => {
          onSelectSibling(prev.id);
        },
      });
    }
    if (next !== undefined) {
      items.push({
        key: "next-option",
        label: "Next option",
        onSelect: () => {
          onSelectSibling(next.id);
        },
      });
    }
  }
  items.push({
    key: "board",
    label: `Board: ${displayBoardTitle(boardTitle, boardSlug)}`,
    to: `/b/${boardSlug}?view=canvas`,
  });
  if (raw !== null) {
    items.push({
      key: "raw",
      label: "Open raw",
      onSelect: () => {
        globalThis.open(raw, "_blank", "noopener,noreferrer");
      },
    });
  }
  return items;
}

/** The floating nav for one artifact: board › title, the version, diff toggle, and Open raw. */
export function FocusedNav({
  title,
  boardSlug,
  boardTitle,
  versions,
  shown,
  version,
  onVersion,
  canDiff = false,
  diffMode = false,
  onToggleDiff,
  siblings,
  siblingIndex = 0,
  onSelectSibling,
}: {
  readonly title: string;
  readonly boardSlug: string;
  readonly boardTitle: string;
  readonly versions: readonly VersionSummary[];
  readonly shown: VersionSummary;
  readonly version: VersionView | undefined;
  readonly onVersion: (number: number) => void;
  readonly canDiff?: boolean | undefined;
  readonly diffMode?: boolean | undefined;
  readonly onToggleDiff?: (() => void) | undefined;
  readonly siblings?: readonly BoardSibling[] | undefined;
  readonly siblingIndex?: number | undefined;
  readonly onSelectSibling?: ((id: string) => void) | undefined;
}): React.JSX.Element {
  const latest = versions[0]?.number;
  const raw =
    version?.contentUrl == null
      ? null
      : new URL(encodeURI(version.entryPath), version.contentUrl).href;

  return (
    <FloatingNav
      lead={
        <>
          <RouterLink
            className="ar-fnav-crumb"
            href={`/b/${boardSlug}?view=canvas`}
          >
            {displayBoardTitle(boardTitle, boardSlug)}
          </RouterLink>
          <span className="ar-fnav-arrow" aria-hidden="true">
            ›
          </span>
          <h1 className="ar-fnav-title">{title}</h1>
        </>
      }
      actions={
        <>
          <label className="ar-fnav-select">
            <span className="ui-sr-only">Version</span>
            <select
              value={shown.number}
              onChange={(event) => {
                onVersion(Number(event.target.value));
              }}
            >
              {versions.map((candidate) => (
                <option key={candidate.id} value={candidate.number}>
                  v{candidate.number}
                  {candidate.number === latest ? " (latest)" : ""}
                </option>
              ))}
            </select>
          </label>
          {canDiff && onToggleDiff !== undefined ? (
            <button
              type="button"
              className="ar-fnav-toggle"
              aria-pressed={diffMode}
              aria-keyshortcuts="D"
              title="Toggle version diff (D)"
              data-testid="diff-toggle"
              onClick={onToggleDiff}
            >
              <GitCompareArrowsIcon aria-hidden="true" size={14} />
              <span>Diff</span>
            </button>
          ) : null}
          {raw === null ? null : (
            <a
              className="ui-icon-btn"
              href={raw}
              target="_blank"
              rel="noreferrer noopener"
              aria-label="Open raw"
              title="Open raw"
            >
              <ExternalLinkIcon aria-hidden="true" />
            </a>
          )}
        </>
      }
      menu={buildFocusedMenu({
        versions,
        latest,
        shown,
        boardSlug,
        boardTitle,
        raw,
        onVersion,
        canDiff,
        onToggleDiff,
        siblings,
        siblingIndex,
        onSelectSibling,
      })}
    />
  );
}

/** Who published the version shown, and their note; it leads the comments panel. */
export function VersionMeta({
  shown,
}: {
  readonly shown: VersionSummary;
}): React.JSX.Element {
  return (
    <p className="ar-focus-meta">
      {shown.publisher.name} published {formatAge(shown.createdAt)}
      {shown.note === "" ? null : (
        <span className="ar-note-text">{shown.note}</span>
      )}
    </p>
  );
}

/** The single flush bottom bar of the focused view: options, web viewport width, comment mode, and inline state status. */
export function FocusedTools({
  showViewportPresets,
  preset,
  onPreset,
  commentMode,
  onCommentMode,
  siblings,
  currentArtifactId,
  onSelectSibling,
  stateSlot,
}: {
  readonly showViewportPresets: boolean;
  readonly preset: PresetId;
  readonly onPreset: (preset: PresetId) => void;
  readonly commentMode: boolean;
  readonly onCommentMode: (on: boolean) => void;
  readonly siblings?: readonly BoardSibling[] | undefined;
  readonly currentArtifactId?: string | undefined;
  readonly onSelectSibling?: ((id: string) => void) | undefined;
  readonly stateSlot?: React.ReactNode;
}): React.JSX.Element {
  const hasSiblings =
    siblings !== undefined &&
    siblings.length > 1 &&
    onSelectSibling !== undefined;

  return (
    <div
      className="ar-focus-dock"
      role="toolbar"
      aria-label="Viewer tools"
      data-testid="focused-dock"
    >
      <div className="ar-focus-dock-left">
        {hasSiblings ? (
          <FocusedOptionSwitcher
            siblings={siblings}
            currentArtifactId={currentArtifactId}
            onSelectSibling={onSelectSibling}
          />
        ) : null}
        {showViewportPresets ? (
          <>
            <Tabs
              label="Viewport width"
              value={preset}
              onChange={onPreset}
              options={PRESET_OPTIONS}
            />
            <span className="ar-cv-sep" aria-hidden="true" />
          </>
        ) : null}
        <button
          type="button"
          className="ar-dock-pill"
          aria-label={
            commentMode ? "Commenting — exit comment mode" : "Comment mode"
          }
          aria-pressed={commentMode}
          aria-keyshortcuts="C"
          data-testid="comment-mode"
          title="Comment mode: click to place a pin (C)"
          onClick={() => {
            onCommentMode(!commentMode);
          }}
        >
          <MessageCircleIcon aria-hidden="true" size={15} strokeWidth={1.75} />
          <span>{commentMode ? "Commenting" : "Comment"}</span>
        </button>
      </div>
      {stateSlot === undefined || stateSlot === null ? null : (
        <div className="ar-focus-dock-right">{stateSlot}</div>
      )}
    </div>
  );
}
