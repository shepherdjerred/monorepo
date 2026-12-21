import { Tabs } from "@shepherdjerred/console-ui";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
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
import type { BoardSibling } from "./focused-data.ts";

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
    label: `Board: ${boardTitle}`,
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
            {boardTitle}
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

/** The bottom pill of the focused view: option switcher, viewport width, and comment mode. */
export function FocusedTools({
  framed,
  preset,
  onPreset,
  commentMode,
  onCommentMode,
  siblings,
  currentArtifactId,
  onSelectSibling,
}: {
  readonly framed: boolean;
  readonly preset: PresetId;
  readonly onPreset: (preset: PresetId) => void;
  readonly commentMode: boolean;
  readonly onCommentMode: (on: boolean) => void;
  readonly siblings?: readonly BoardSibling[] | undefined;
  readonly currentArtifactId?: string | undefined;
  readonly onSelectSibling?: ((id: string) => void) | undefined;
}): React.JSX.Element {
  const hasSiblings =
    siblings !== undefined &&
    siblings.length > 1 &&
    onSelectSibling !== undefined;
  const currentIndex =
    siblings === undefined || currentArtifactId === undefined
      ? -1
      : siblings.findIndex((sibling) => sibling.id === currentArtifactId);
  const safeIndex = Math.max(0, currentIndex);

  function stepSibling(direction: 1 | -1): void {
    if (!hasSiblings) return;
    const target =
      siblings[(safeIndex + direction + siblings.length) % siblings.length];
    if (target !== undefined) onSelectSibling(target.id);
  }

  return (
    <div
      className="ar-cv-toolbar ar-focus-tools"
      role="toolbar"
      aria-label="Viewer tools"
    >
      {hasSiblings ? (
        <>
          <div className="ar-opt-switch" data-testid="option-switcher">
            <button
              type="button"
              className="ar-cv-tool ar-opt-step"
              aria-label="Previous option"
              aria-keyshortcuts=","
              title="Previous option (,)"
              data-testid="prev-option"
              onClick={() => {
                stepSibling(-1);
              }}
            >
              <ChevronLeftIcon
                aria-hidden="true"
                size={18}
                strokeWidth={1.75}
              />
            </button>
            {siblings.length <= 7 ? (
              siblings.map((sibling) => {
                const isCurrent = sibling.id === currentArtifactId;
                return (
                  <button
                    key={sibling.id}
                    type="button"
                    className="ar-opt-pill"
                    title={sibling.title}
                    aria-current={isCurrent ? "page" : undefined}
                    data-active={isCurrent}
                    onClick={() => {
                      onSelectSibling(sibling.id);
                    }}
                  >
                    {sibling.shortLabel}
                  </button>
                );
              })
            ) : (
              <span className="ar-opt-counter">
                {safeIndex + 1} / {siblings.length}
              </span>
            )}
            <button
              type="button"
              className="ar-cv-tool ar-opt-step"
              aria-label="Next option"
              aria-keyshortcuts="."
              title="Next option (.)"
              data-testid="next-option"
              onClick={() => {
                stepSibling(1);
              }}
            >
              <ChevronRightIcon
                aria-hidden="true"
                size={18}
                strokeWidth={1.75}
              />
            </button>
          </div>
          <span className="ar-cv-sep" aria-hidden="true" />
        </>
      ) : null}
      {framed ? (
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
        className="ar-cv-tool"
        aria-label="Comment mode"
        aria-pressed={commentMode}
        aria-keyshortcuts="C"
        data-testid="comment-mode"
        title="Comment mode: click to place a pin (C)"
        onClick={() => {
          onCommentMode(!commentMode);
        }}
      >
        <MessageCircleIcon aria-hidden="true" size={20} strokeWidth={1.5} />
      </button>
    </div>
  );
}
