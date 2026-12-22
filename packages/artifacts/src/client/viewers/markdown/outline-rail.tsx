import { PinIcon } from "lucide-react";
import { useCallback, useEffect, useState, type RefObject } from "react";

export type TocEntry = {
  readonly id: string;
  readonly text: string;
  readonly level: 2 | 3;
};

export function slugifyHeading(text: string): string {
  return (
    text
      .toLowerCase()
      .replaceAll(/[^a-z0-9\s-]/gu, "")
      .trim()
      .replaceAll(/\s+/gu, "-")
      .slice(0, 64) || "section"
  );
}

/**
 * Extracts `h2`/`h3` headings from rendered Markdown, assigns stable IDs, and
 * tracks the active heading as the document scrolls.
 */
export function useMarkdownOutline(options: {
  readonly enabled: boolean;
  readonly text: string | null;
  readonly versionId: string;
  readonly contentRef: RefObject<HTMLElement | null>;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const { enabled, text, versionId, contentRef, scrollRef } = options;
  const [entries, setEntries] = useState<readonly TocEntry[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    const content = contentRef.current;
    if (!enabled || content === null || text === null) {
      setEntries([]);
      setActiveId(null);
      return;
    }
    const counts = new Map<string, number>();
    const found: TocEntry[] = [];
    for (const heading of content.querySelectorAll("h2, h3")) {
      const label = heading.textContent.trim();
      if (label === "") continue;
      const base = slugifyHeading(label);
      const count = (counts.get(base) ?? 0) + 1;
      counts.set(base, count);
      const id =
        count === 1 ? `ar-sec-${base}` : `ar-sec-${base}-${String(count)}`;
      heading.id = id;
      found.push({
        id,
        text: label,
        level: heading.tagName === "H2" ? 2 : 3,
      });
    }
    setEntries(found);
    setActiveId(found[0]?.id ?? null);
  }, [enabled, text, versionId, contentRef]);

  const updateActive = useCallback(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (scroller === null || content === null || entries.length === 0) return;
    const threshold = scroller.getBoundingClientRect().top + 110;
    let current = entries[0]?.id ?? null;
    for (const entry of entries) {
      const el = content.querySelector(`#${CSS.escape(entry.id)}`);
      if (el !== null && el.getBoundingClientRect().top <= threshold) {
        current = entry.id;
      }
    }
    setActiveId(current);
  }, [entries, contentRef, scrollRef]);

  const select = useCallback(
    (id: string) => {
      const target = contentRef.current?.querySelector(`#${CSS.escape(id)}`);
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      setActiveId(id);
    },
    [contentRef],
  );

  const togglePin = useCallback(() => {
    setPinned((current) => !current);
  }, []);

  return { entries, activeId, pinned, togglePin, select, updateActive };
}

export function DocumentOutlineRail({
  entries,
  activeId,
  pinned,
  onTogglePin,
  onSelect,
}: {
  readonly entries: readonly TocEntry[];
  readonly activeId: string | null;
  readonly pinned: boolean;
  readonly onTogglePin: () => void;
  readonly onSelect: (id: string) => void;
}): React.JSX.Element | null {
  if (entries.length < 2) return null;
  return (
    <nav
      className={`ar-md-toc${pinned ? " ar-md-toc-pinned" : ""}`}
      aria-label="Document outline"
      data-testid="markdown-toc"
    >
      <ul className="ar-md-toc-list">
        {entries.map((entry) => (
          <li
            key={entry.id}
            className={`ar-md-toc-item ar-md-toc-l${String(entry.level)}${activeId === entry.id ? " ar-md-toc-active" : ""}`}
          >
            <button
              type="button"
              className="ar-md-toc-link"
              aria-current={activeId === entry.id ? "location" : undefined}
              onClick={() => {
                onSelect(entry.id);
              }}
            >
              <span className="ar-md-toc-rail" aria-hidden="true" />
              <span className="ar-md-toc-label">{entry.text}</span>
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="ar-md-toc-pin"
        aria-pressed={pinned}
        title={pinned ? "Unpin outline" : "Pin outline open"}
        onClick={onTogglePin}
      >
        <PinIcon aria-hidden="true" size={12} />
        <span>{pinned ? "Unpin outline" : "Pin outline"}</span>
      </button>
    </nav>
  );
}
