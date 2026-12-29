import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import {
  Activity,
  Brain,
  CircleDot,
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
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Fragment } from "react";

export type MessageSearchHit = {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly sessionKind: "home" | "topic";
  readonly archived: boolean;
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly createdAt: string;
  readonly snippet: string;
};

export type SnippetSegment = {
  readonly offset: number;
  readonly text: string;
  readonly mark: boolean;
};

export type PaletteSection = "Chats" | "Navigate" | "Actions" | "Messages";

export type PaletteItem = {
  readonly id: string;
  readonly group: "chats" | "actions" | "messages";
  readonly section: PaletteSection;
  readonly label: string;
  readonly snippetSegments?: readonly SnippetSegment[];
  readonly hint: string;
  readonly shortcut?: string;
  readonly onSelect: () => void;
};

const PALETTE_SECTIONS: readonly PaletteSection[] = [
  "Chats",
  "Navigate",
  "Actions",
  "Messages",
];

const PALETTE_ICON_BY_ID: Readonly<Record<string, LucideIcon>> = {
  "sess-home": CircleDot,
  "act-library": Images,
  "act-brain": Brain,
  "act-kvm": Monitor,
  "act-vault": KeyRound,
  "act-manage-context": Gauge,
  "act-approvals": ShieldAlert,
  "act-heartbeat": Activity,
  "act-settings": Settings,
  "act-shortcuts": Keyboard,
  "act-rename-current": Pencil,
  "act-pin-current": Pin,
  "act-delete-current": Trash2,
};

export type ShellCommandCallbacks = {
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
  readonly onNewChat: () => void;
  readonly onOpenContext: () => void;
  readonly onOpenKvm: () => void;
  readonly onOpenApprovals: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onRunHeartbeat: () => void;
};

const PALETTE_SHORTCUT_BY_ID: Readonly<Record<string, string>> = {
  "act-library": "G L",
  "act-brain": "G B",
  "act-new-topic": "⌘⇧O",
  "act-heartbeat": "/heartbeat",
  "act-settings": "⌘,",
  "act-shortcuts": "?",
};

type ActionSpec = readonly [
  id: string,
  label: string,
  hint: string,
  action: () => void,
];

function mapActionSpecs(
  section: "Navigate" | "Actions",
  onClose: () => void,
  specs: readonly ActionSpec[],
): PaletteItem[] {
  return specs.map(([id, label, hint, action]) => {
    const shortcut = PALETTE_SHORTCUT_BY_ID[id];
    return {
      id,
      group: "actions",
      section,
      label,
      hint,
      ...(shortcut === undefined ? {} : { shortcut }),
      onSelect: () => {
        onClose();
        action();
      },
    };
  });
}

export function buildPaletteActions(
  opts: ShellCommandCallbacks & {
    readonly hasKvm: boolean;
    readonly vaultUrl: string | null;
    readonly onClose: () => void;
  },
): PaletteItem[] {
  const go = (id: string) => () => {
    opts.onNavigateSession(id);
  };
  const navSpecs: ActionSpec[] = [
    ["act-library", "Library", "Files, thumbnails & Artifacts", go("library")],
    [
      "act-brain",
      "Agent Brain",
      "Memory, soul, skills & heartbeat",
      go("brain"),
    ],
  ];
  if (opts.hasKvm) {
    navSpecs.push(["act-kvm", "Jobs Desktop", "NanoKVM Pro", opts.onOpenKvm]);
  }
  if (opts.vaultUrl?.startsWith("https://") === true) {
    const url = opts.vaultUrl;
    navSpecs.push([
      "act-vault",
      "Open Iris Vault",
      "Passkeys & synced logins",
      () => {
        globalThis.open(url, "_blank", "noopener,noreferrer");
      },
    ]);
  }
  return [
    ...mapActionSpecs("Navigate", opts.onClose, navSpecs),
    ...mapActionSpecs("Actions", opts.onClose, [
      ["act-new-topic", "New chat", "Start a new topic", opts.onNewChat],
      [
        "act-manage-context",
        "Usage…",
        "Context tokens & API spend",
        opts.onOpenContext,
      ],
      [
        "act-approvals",
        "Approvals & guardrails",
        "Pending requests & rules",
        opts.onOpenApprovals,
      ],
      [
        "act-heartbeat",
        "Run heartbeat check",
        "Proactive check in Home",
        opts.onRunHeartbeat,
      ],
      [
        "act-settings",
        "Open Settings",
        "Appearance, alerts & sync",
        opts.onOpenSettings,
      ],
      [
        "act-shortcuts",
        "Keyboard shortcuts",
        "View all key bindings",
        opts.onOpenShortcuts,
      ],
    ]),
  ];
}

export function buildActiveTopicActions(opts: {
  readonly activeTopic: SessionMeta | undefined;
  readonly onClose: () => void;
  readonly onRenameChat: (session: SessionMeta) => void;
  readonly onTogglePinChat: (session: SessionMeta) => void;
  readonly onToggleArchiveChat: (session: SessionMeta) => void;
  readonly onDeleteChat: (session: SessionMeta) => void;
}): PaletteItem[] {
  const { activeTopic } = opts;
  if (activeTopic === undefined) return [];
  const isArchived = activeTopic.archivedAt !== null;
  const run = (fn: (s: SessionMeta) => void) => () => {
    fn(activeTopic);
  };
  const specs: ActionSpec[] = [
    [
      "act-rename-current",
      `Rename "${activeTopic.title}"`,
      "Edit title",
      run(opts.onRenameChat),
    ],
  ];
  if (!isArchived) {
    specs.push([
      "act-pin-current",
      activeTopic.pinned ? "Unpin chat" : "Pin chat",
      activeTopic.title,
      run(opts.onTogglePinChat),
    ]);
  }
  specs.push(
    [
      "act-archive-current",
      isArchived ? "Unarchive chat" : "Archive chat",
      activeTopic.title,
      run(opts.onToggleArchiveChat),
    ],
    [
      "act-delete-current",
      "Delete chat…",
      activeTopic.title,
      run(opts.onDeleteChat),
    ],
  );
  return mapActionSpecs("Actions", opts.onClose, specs);
}

export function buildSessionPaletteItems(
  sessions: readonly SessionMeta[],
  onClose: () => void,
  onNavigateSession: (sessionId: string, messageId?: string) => void,
): PaletteItem[] {
  return sessions
    .filter((session) => session.archivedAt === null)
    .map((session) => ({
      id: `sess-${session.id}`,
      group: "chats",
      section: "Chats",
      label: session.kind === "home" ? "Home" : session.title,
      hint: session.kind !== "home" && session.pinned ? "Pinned" : "",
      onSelect: () => {
        onClose();
        onNavigateSession(session.id);
      },
    }));
}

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

function PaletteRow(props: {
  readonly item: PaletteItem;
  readonly index: number;
  readonly active: boolean;
  readonly onHoverIndex: (index: number) => void;
}) {
  const { item } = props;
  const segments = item.snippetSegments;
  const isMessage = segments !== undefined;
  return (
    <button
      type="button"
      className={
        isMessage
          ? "iris-palette-item iris-palette-hit-item"
          : "iris-palette-item"
      }
      data-active={props.active ? "true" : "false"}
      onMouseEnter={() => {
        props.onHoverIndex(props.index);
      }}
      onClick={item.onSelect}
    >
      <span className="iris-palette-item-main">
        <span className="iris-palette-item-icon">
          <PaletteItemIcon id={item.id} />
        </span>
        {isMessage ? (
          <span className="iris-palette-hit-body">
            <span className="iris-palette-snippet">
              {segments.map((seg) =>
                seg.mark ? (
                  <mark key={seg.offset} className="iris-search-mark">
                    {seg.text}
                  </mark>
                ) : (
                  <span key={seg.offset}>{seg.text}</span>
                ),
              )}
            </span>
            <span className="iris-palette-hit-sub">{item.hint}</span>
          </span>
        ) : (
          <span className="iris-palette-item-label">{item.label}</span>
        )}
      </span>
      {isMessage || (item.hint === "" && item.shortcut === undefined) ? null : (
        <span className="iris-palette-item-meta">
          {item.hint === "" ? null : (
            <span className="iris-palette-item-hint">{item.hint}</span>
          )}
          {item.shortcut === undefined ? null : (
            <kbd className="iris-kbd">{item.shortcut}</kbd>
          )}
        </span>
      )}
    </button>
  );
}

export function PaletteResultsList(props: {
  readonly items: readonly PaletteItem[];
  readonly activeIndex: number;
  readonly searchingMessages?: boolean;
  readonly onHoverIndex: (index: number) => void;
}) {
  const searching = props.searchingMessages ?? false;
  if (props.items.length === 0) {
    return (
      <p className="iris-palette-empty">
        {searching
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
          section === "Messages" && searching && entries.length === 0;
        if (!showSearching && entries.length === 0) return null;
        return (
          <Fragment key={section}>
            <div className="iris-palette-section-header" aria-hidden="true">
              {section}
            </div>
            <div role="group" aria-label={section}>
              {entries.length > 0 ? (
                entries.map(({ item, index }) => (
                  <PaletteRow
                    key={item.id}
                    item={item}
                    index={index}
                    active={index === props.activeIndex}
                    onHoverIndex={props.onHoverIndex}
                  />
                ))
              ) : (
                <p className="iris-palette-searching">Searching messages…</p>
              )}
            </div>
          </Fragment>
        );
      })}
    </>
  );
}
