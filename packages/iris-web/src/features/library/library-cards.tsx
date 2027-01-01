import {
  Download,
  ExternalLink,
  FileText,
  Film,
  Image as ImageIcon,
  MessageSquare,
  Music,
  Share2,
  Sparkles,
  UploadCloud,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { safeHttpsUrl } from "#src/features/approvals/vault-links.ts";
import {
  formatArtifactBoardMeta,
  formatArtifactSummary,
  formatLibraryDate,
  formatLibraryItemMeta,
  humanizeLibraryFilename,
  LIBRARY_CAT_LABELS,
  pluralizeLibrary,
  type ArtifactBoard,
  type ArtifactItem,
  type ItemPublishState,
  type LibraryItem,
  type LibraryItemCategory,
} from "#src/features/library/library-helpers.ts";
import {
  canNativeShare,
  nativeShare,
} from "#src/features/mobile/mobile-hooks.ts";
import { attachmentDownloadUrl } from "#src/sync/uploads.ts";

const EXT = { target: "_blank", rel: "noopener noreferrer" } as const;
const SKEL_KEYS = ["sk-1", "sk-2", "sk-3", "sk-4", "sk-5", "sk-6"] as const;
const SKEL_HEAD = [
  { inlineSize: "68%" },
  { inlineSize: "48%", blockSize: "0.72rem" },
  { inlineSize: "86%", blockSize: "0.78rem" },
] as const;
const SKEL_FOOT = ["5.2rem", "6.4rem"] as const;
const GHOST_BTN = "iris-btn iris-btn-ghost iris-btn-sm";
const cardClass = (deferred?: boolean) =>
  deferred === true ? "iris-lib-card iris-msg-deferred" : "iris-lib-card";
type InspectImage = (item: LibraryItem, el: HTMLImageElement | null) => void;

export function ExtBtnLink(p: {
  readonly href: string | null;
  readonly label: string;
  readonly className?: string;
  readonly ariaLabel?: string;
}) {
  return p.href === null ? null : (
    <a
      href={p.href}
      {...EXT}
      className={p.className ?? "iris-btn iris-btn-sm"}
      aria-label={p.ariaLabel}
    >
      <ExternalLink size={13} aria-hidden="true" /> {p.label}
    </a>
  );
}

export function LibraryNotice(p: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly body: string;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="iris-wb-empty iris-surface-empty">
      {p.icon}
      <h3>{p.title}</h3>
      <p>{p.body}</p>
      {p.actions === undefined ? null : (
        <div className="iris-surface-chips">{p.actions}</div>
      )}
    </div>
  );
}

export function LibrarySkeletonGrid(p: {
  readonly label: string;
  readonly showMedia?: boolean;
}) {
  return (
    <div
      className="iris-lib-grid iris-chat-skeleton"
      role="status"
      aria-label={p.label}
      aria-busy="true"
    >
      {SKEL_KEYS.map((key) => (
        <article
          key={key}
          className="iris-lib-card iris-library-skeleton-card"
          aria-hidden="true"
        >
          {(p.showMedia ?? true) ? (
            <span className="iris-chat-skeleton-bar iris-library-sk-media" />
          ) : null}
          <header>
            {SKEL_HEAD.map((s) => (
              <span
                key={s.inlineSize}
                className="iris-chat-skeleton-bar"
                style={s}
              />
            ))}
          </header>
          <footer>
            {SKEL_FOOT.map((inlineSize) => (
              <span
                key={inlineSize}
                className="iris-chat-skeleton-bar"
                style={{ inlineSize, blockSize: "1.4rem" }}
              />
            ))}
          </footer>
        </article>
      ))}
    </div>
  );
}

export function FilterChips<T extends string>(p: {
  readonly options: readonly (readonly [T, string])[];
  readonly value: T;
  readonly label: string;
  readonly onChange: (next: T) => void;
}) {
  return (
    <div
      className="iris-surface-chips iris-filter-chips-scroll"
      role="group"
      aria-label={p.label}
    >
      {p.options.map(([opt, text]) => (
        <button
          key={opt}
          type="button"
          className="iris-surface-chip"
          aria-pressed={p.value === opt}
          onClick={() => {
            p.onChange(opt);
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function fallbackMedia(cat: LibraryItemCategory, mediaType: string) {
  if (cat === "visualizer") {
    return (
      <span className="iris-lib-viz-badge">
        <Sparkles size={15} aria-hidden="true" /> HTML Visualizer
      </span>
    );
  }
  if (cat === "image") return <ImageIcon size={24} aria-hidden="true" />;
  if (cat === "document") return <FileText size={24} aria-hidden="true" />;
  const Icon = mediaType.startsWith("audio/") ? Music : Film;
  return <Icon size={24} aria-hidden="true" />;
}

function CardMedia(p: {
  readonly item: LibraryItem;
  readonly title: string;
  readonly onOpenViz: (item: LibraryItem) => void;
  readonly onInspect: InspectImage;
}) {
  const thumbImgRef = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  const { item: it } = p;
  const isViz = it.category === "visualizer";
  const interactive = it.category === "image" || isViz;
  const media =
    !failed && it.hasThumbnail ? (
      <img
        ref={thumbImgRef}
        src={`/api/thumbnails/${encodeURIComponent(it.sessionId)}/${encodeURIComponent(it.filename)}`}
        alt={interactive ? "" : (it.caption ?? p.title)}
        loading="lazy"
        onError={() => {
          setFailed(true);
        }}
      />
    ) : (
      <div
        className="iris-lib-media-fallback"
        data-category={it.category}
        aria-hidden="true"
      >
        {fallbackMedia(it.category, it.mediaType)}
      </div>
    );
  if (!interactive) return media;
  const label = isViz ? `Open ${p.title} in Workbench` : `Inspect ${p.title}`;
  return (
    <button
      type="button"
      className="iris-library-thumb-btn"
      aria-label={label}
      onClick={() => {
        if (isViz) p.onOpenViz(it);
        else p.onInspect(it, thumbImgRef.current);
      }}
    >
      {media}
    </button>
  );
}

function CardTitleRow(p: {
  readonly title: string;
  readonly tooltip?: string;
  readonly badge: string;
}) {
  return (
    <div className="iris-lib-head-row">
      <h3 className="iris-lib-title" data-iris-tooltip={p.tooltip ?? p.title}>
        {p.title}
      </h3>
      <span className="iris-pill">{p.badge}</span>
    </div>
  );
}

export function LibraryItemCard(p: {
  readonly item: LibraryItem;
  readonly deferred?: boolean;
  readonly publishState: ItemPublishState | undefined;
  readonly onOpenVisualizer: (item: LibraryItem) => void;
  readonly onInspectImage: InspectImage;
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
  readonly onPublish: (item: LibraryItem) => void;
}) {
  const { item: it, publishState: pub } = p;
  const { title, rawName } = humanizeLibraryFilename(it.name, it.createdAt);
  const session = it.sessionKind === "home" ? "Home" : it.sessionTitle;
  const badge = LIBRARY_CAT_LABELS[it.category];
  const busy = pub?.pending === true;
  const pubHref = safeHttpsUrl(pub?.url);
  const pubErr = pub?.error ?? null;
  const dlUrl = attachmentDownloadUrl(it.sessionId, it.blobRef, rawName);

  return (
    <article className={cardClass(p.deferred)}>
      <CardMedia
        item={it}
        title={title}
        onOpenViz={p.onOpenVisualizer}
        onInspect={p.onInspectImage}
      />
      <header>
        <CardTitleRow title={title} tooltip={rawName} badge={badge} />
        <div className="iris-lib-meta" data-iris-tooltip={session}>
          {formatLibraryItemMeta(it)}
        </div>
      </header>
      {(it.caption?.trim() ?? "") !== "" && (
        <p className="iris-library-card-summary">{it.caption}</p>
      )}
      <footer>
        {it.category === "document" || it.category === "media" ? (
          <a
            href={dlUrl}
            download={rawName}
            className={GHOST_BTN}
            aria-label={`Download ${title}`}
          >
            <Download size={13} aria-hidden="true" /> Download
          </a>
        ) : null}
        <button
          type="button"
          className={GHOST_BTN}
          aria-label={`Jump to chat for ${title}`}
          onClick={() => {
            p.onNavigateSession(it.sessionId, it.messageId);
          }}
        >
          <MessageSquare size={13} aria-hidden="true" /> Jump to chat
        </button>
        {canNativeShare() ? (
          <button
            type="button"
            className={GHOST_BTN}
            aria-label={`Share ${title}`}
            onClick={() => {
              void nativeShare({
                title,
                url: new URL(dlUrl, globalThis.location.origin).href,
              });
            }}
          >
            <Share2 size={13} aria-hidden="true" /> Share
          </button>
        ) : null}
        {pubHref === null ? (
          <button
            type="button"
            className={GHOST_BTN}
            aria-label={`Publish to Artifacts: ${title}`}
            disabled={busy}
            aria-busy={busy}
            onClick={() => {
              p.onPublish(it);
            }}
          >
            <UploadCloud size={13} aria-hidden="true" />{" "}
            {busy ? "Publishing…" : "Publish to Artifacts"}
          </button>
        ) : (
          <ExtBtnLink
            href={pubHref}
            label="View in Artifacts"
            className="iris-btn iris-btn-sm iris-lib-published"
            ariaLabel={`View in Artifacts: ${title}`}
          />
        )}
        {pubErr === null ? null : (
          <span className="iris-lib-err" role="alert">
            {pubErr}
          </span>
        )}
      </footer>
    </article>
  );
}

export function ArtifactBoardStrip(p: {
  readonly boards: readonly ArtifactBoard[];
}) {
  if (p.boards.length === 0) return null;
  return (
    <section className="iris-ui-stack">
      <h2 className="iris-surface-kicker">Boards</h2>
      <ul className="iris-lib-grid" role="list">
        {p.boards.map((b) => {
          const href = safeHttpsUrl(b.url);
          const badge = pluralizeLibrary(b.artifactCount, "item");
          const body = (
            <>
              <CardTitleRow title={b.title} badge={badge} />
              {b.description === "" ? null : <p>{b.description}</p>}
              <div className="iris-lib-meta">{formatArtifactBoardMeta(b)}</div>
            </>
          );
          return (
            <li key={b.id}>
              {href === null ? (
                <div className="iris-board-card">{body}</div>
              ) : (
                <a href={href} {...EXT} className="iris-board-card">
                  {body}
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ArtifactItemCard(p: {
  readonly item: ArtifactItem;
  readonly deferred?: boolean;
}) {
  const { item: i } = p;
  return (
    <article className={cardClass(p.deferred)}>
      <header>
        <CardTitleRow title={i.title} badge={i.kind} />
        <div className="iris-lib-meta">{`${i.boardTitle} · ${formatLibraryDate(i.createdAt)}`}</div>
      </header>
      <p className="iris-library-card-summary">{formatArtifactSummary(i)}</p>
      <footer>
        <ExtBtnLink
          href={safeHttpsUrl(i.url)}
          label="Open in Artifacts"
          className={GHOST_BTN}
          ariaLabel={`Open in Artifacts: ${i.title}`}
        />
      </footer>
    </article>
  );
}
