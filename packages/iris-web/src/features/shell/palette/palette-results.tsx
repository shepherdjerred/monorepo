import type { Tag as ChatTag } from "@shepherdjerred/iris-protocol/sessions";
import {
  Activity,
  Brain,
  ChevronDown,
  ChevronUp,
  CircleDot,
  EyeOff,
  Gauge,
  Images,
  Keyboard,
  KeyRound,
  Layers,
  MessageSquare,
  MessageSquareText,
  Monitor,
  Pencil,
  Pin,
  Plus,
  Settings,
  ShieldAlert,
  Tag,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Fragment } from "react";
import type {
  PaletteItem,
  PaletteSection,
} from "#src/features/shell/palette/palette-items.tsx";
import { tagColorStyle } from "#src/features/shell/tags/sidebar-tags-bar.tsx";
import { ImportedSourceBadge } from "#src/features/shell/tags/source-badge.tsx";

const PALETTE_SECTIONS: readonly PaletteSection[] = [
  "Chats",
  "Messages",
  "Navigate",
  "Actions",
];

const PALETTE_ICON_BY_ID: Readonly<Record<string, LucideIcon>> = {
  "sess-home": CircleDot,
  "act-library": Images,
  "act-brain": Brain,
  "act-kvm": Monitor,
  "act-vault": KeyRound,
  "act-manage-context": Gauge,
  "act-approvals": ShieldAlert,
  "act-tags": Tag,
  "act-streamer-mode": EyeOff,
  "act-heartbeat": Activity,
  "act-settings": Settings,
  "act-shortcuts": Keyboard,
  "act-rename-current": Pencil,
  "act-tags-current": Tag,
  "act-pin-current": Pin,
  "act-delete-current": Trash2,
};

function PaletteItemIcon({ id }: { readonly id: string }) {
  const Icon =
    PALETTE_ICON_BY_ID[id] ??
    (id.startsWith("sess-")
      ? MessageSquare
      : id.startsWith("msg-")
        ? MessageSquareText
        : id.startsWith("act-new")
          ? Plus
          : Layers);
  return <Icon size={14} aria-hidden="true" />;
}

function MiniTagList({
  tags,
}: {
  readonly tags: readonly ChatTag[] | undefined;
}) {
  if (tags === undefined || tags.length === 0) return null;
  return (
    <span className="iris-palette-chat-tags">
      {tags.slice(0, 3).map((tag) => (
        <span
          key={tag.id}
          className="iris-palette-mini-tag"
          style={tagColorStyle(tag.color)}
        >
          <Tag size={9} className="iris-tag-glyph" aria-hidden="true" />
          <span>{tag.name}</span>
        </span>
      ))}
    </span>
  );
}

function StandardPaletteRow({
  item,
  index,
  active,
  onHoverIndex,
}: {
  readonly item: PaletteItem;
  readonly index: number;
  readonly active: boolean;
  readonly onHoverIndex: (index: number) => void;
}) {
  return (
    <button
      type="button"
      className="iris-palette-item"
      data-active={active ? "true" : "false"}
      onMouseEnter={() => {
        onHoverIndex(index);
      }}
      onClick={item.onSelect}
    >
      <span className="iris-palette-item-main">
        <span className="iris-palette-item-icon">
          <PaletteItemIcon id={item.id} />
        </span>
        <span className="iris-palette-item-label">{item.label}</span>
        <ImportedSourceBadge source={item.externalSource} />
        <MiniTagList tags={item.sessionTags} />
      </span>
      <span className="iris-palette-item-meta">
        {item.pinned === true ? (
          <span className="iris-pill">Pinned</span>
        ) : null}
        {item.archived === true ? (
          <span className="iris-pill">Archived</span>
        ) : null}
        {item.hint === "" ? null : (
          <span className="iris-palette-item-hint">{item.hint}</span>
        )}
        {item.shortcut === undefined ? null : (
          <kbd className="iris-kbd">{item.shortcut}</kbd>
        )}
      </span>
    </button>
  );
}

function MessageGroupCard({
  entries,
  activeIndex,
  expanded,
  onToggleExpand,
  onHoverIndex,
}: {
  readonly entries: readonly {
    readonly item: PaletteItem;
    readonly index: number;
  }[];
  readonly activeIndex: number;
  readonly expanded: boolean;
  readonly onToggleExpand: () => void;
  readonly onHoverIndex: (index: number) => void;
}) {
  const first = entries[0]?.item;
  const hitInfo = first?.messageHit;
  if (first === undefined || hitInfo === undefined) return null;
  const extraCount = hitInfo.groupTotalMatches - 1;

  return (
    <div className="iris-palette-hit-group">
      <div className="iris-palette-hit-group-head">
        <span className="iris-palette-hit-group-title">
          <span className="iris-palette-hit-group-title-text">
            {hitInfo.groupTitle}
          </span>
          <ImportedSourceBadge source={first.externalSource} />
          <MiniTagList tags={first.sessionTags} />
        </span>
        <span className="iris-palette-hit-group-meta">
          {first.archived === true ? (
            <span className="iris-pill">Archived</span>
          ) : null}
          {hitInfo.groupTotalMatches > 1 ? (
            <span className="iris-pill">
              {String(hitInfo.groupTotalMatches)} matches
            </span>
          ) : null}
        </span>
      </div>

      {entries.map(({ item, index }) => {
        const mh = item.messageHit;
        if (mh === undefined) return null;
        return (
          <button
            key={item.id}
            type="button"
            className="iris-palette-item iris-palette-hit-item iris-palette-hit-row"
            data-active={index === activeIndex ? "true" : "false"}
            onMouseEnter={() => {
              onHoverIndex(index);
            }}
            onClick={item.onSelect}
          >
            <span className="iris-palette-role-badge" data-role={mh.role}>
              {mh.role === "user" ? "You" : "Iris"}
            </span>
            <span className="iris-palette-hit-body">
              <span className="iris-palette-snippet">
                {mh.snippetSegments.map((seg) =>
                  seg.mark ? (
                    <mark key={seg.offset} className="iris-search-mark">
                      {seg.text}
                    </mark>
                  ) : (
                    <span key={seg.offset}>{seg.text}</span>
                  ),
                )}
              </span>
            </span>
            {mh.dateLabel === "" ? null : (
              <span className="iris-palette-hit-date">{mh.dateLabel}</span>
            )}
          </button>
        );
      })}

      {extraCount > 0 ? (
        <button
          type="button"
          className="iris-palette-more-hits-btn"
          aria-expanded={expanded}
          onClick={onToggleExpand}
        >
          {expanded ? (
            <>
              <ChevronUp size={13} aria-hidden="true" />
              <span>Hide extra matches</span>
            </>
          ) : (
            <>
              <ChevronDown size={13} aria-hidden="true" />
              <span>
                Show {String(extraCount)} more{" "}
                {extraCount === 1 ? "match" : "matches"} in this chat
              </span>
            </>
          )}
        </button>
      ) : null}
    </div>
  );
}

function GroupedMessagesSection({
  entries,
  activeIndex,
  expandedSessions,
  onToggleExpandSession,
  onHoverIndex,
}: {
  readonly entries: readonly {
    readonly item: PaletteItem;
    readonly index: number;
  }[];
  readonly activeIndex: number;
  readonly expandedSessions: ReadonlySet<string>;
  readonly onToggleExpandSession: (sessionId: string) => void;
  readonly onHoverIndex: (index: number) => void;
}) {
  const bySession = new Map<
    string,
    { readonly item: PaletteItem; readonly index: number }[]
  >();
  for (const entry of entries) {
    const sid = entry.item.messageHit?.groupSessionId ?? entry.item.id;
    const list = bySession.get(sid);
    if (list === undefined) bySession.set(sid, [entry]);
    else list.push(entry);
  }
  return (
    <div role="group" aria-label="Messages">
      {[...bySession.entries()].map(([sessionId, groupEntries]) => (
        <MessageGroupCard
          key={sessionId}
          entries={groupEntries}
          activeIndex={activeIndex}
          expanded={expandedSessions.has(sessionId)}
          onToggleExpand={() => {
            onToggleExpandSession(sessionId);
          }}
          onHoverIndex={onHoverIndex}
        />
      ))}
    </div>
  );
}

export function PaletteResultsList(props: {
  readonly items: readonly PaletteItem[];
  readonly activeIndex: number;
  readonly searchingMessages: boolean;
  readonly expandedSessions: ReadonlySet<string>;
  readonly onToggleExpandSession: (sessionId: string) => void;
  readonly onHoverIndex: (index: number) => void;
}) {
  if (props.items.length === 0) {
    return (
      <p className="iris-palette-empty">
        {props.searchingMessages
          ? "Searching messages…"
          : "No matching chats, messages, or commands."}
      </p>
    );
  }
  const bySection = new Map<
    PaletteSection,
    { readonly item: PaletteItem; readonly index: number }[]
  >();
  for (const [index, item] of props.items.entries()) {
    const bucket = bySection.get(item.section);
    if (bucket === undefined) bySection.set(item.section, [{ item, index }]);
    else bucket.push({ item, index });
  }
  return (
    <>
      {PALETTE_SECTIONS.map((section) => {
        const entries = bySection.get(section) ?? [];
        const showSearching =
          section === "Messages" &&
          props.searchingMessages &&
          entries.length === 0;
        if (!showSearching && entries.length === 0) return null;
        return (
          <Fragment key={section}>
            <div className="iris-palette-section-header" aria-hidden="true">
              {section}
            </div>
            {entries.length === 0 ? (
              <p className="iris-palette-searching">Searching messages…</p>
            ) : section === "Messages" ? (
              <GroupedMessagesSection
                entries={entries}
                activeIndex={props.activeIndex}
                expandedSessions={props.expandedSessions}
                onToggleExpandSession={props.onToggleExpandSession}
                onHoverIndex={props.onHoverIndex}
              />
            ) : (
              <div role="group" aria-label={section}>
                {entries.map(({ item, index }) => (
                  <StandardPaletteRow
                    key={item.id}
                    item={item}
                    index={index}
                    active={index === props.activeIndex}
                    onHoverIndex={props.onHoverIndex}
                  />
                ))}
              </div>
            )}
          </Fragment>
        );
      })}
    </>
  );
}
