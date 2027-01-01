import type {
  ExternalChatSource,
  SessionMeta,
  Tag as ChatTag,
} from "@shepherdjerred/iris-protocol/sessions";
import type { ChatActionHandlers } from "#src/features/shell/chat-actions-menu.tsx";
import {
  formatRelativeHitDate,
  groupMessageHitsBySession,
  parseSnippetSegments,
  type MessageSearchHit,
  type SnippetSegment,
} from "#src/features/shell/palette/search-utils.ts";

export type PaletteSection = "Chats" | "Messages" | "Navigate" | "Actions";
export type PaletteScope = "all" | "chats" | "messages" | "actions";

export type PaletteItem = {
  readonly id: string;
  readonly group: "chats" | "actions" | "messages";
  readonly section: PaletteSection;
  readonly label: string;
  readonly hint: string;
  readonly searchText?: string;
  readonly shortcut?: string;
  readonly sessionId?: string;
  readonly sessionTags?: readonly ChatTag[];
  readonly externalSource?: ExternalChatSource;
  readonly archived?: boolean;
  readonly pinned?: boolean;
  readonly updatedLabel?: string;
  readonly messageHit?: {
    readonly role: "user" | "assistant";
    readonly dateLabel: string;
    readonly snippetSegments: readonly SnippetSegment[];
    readonly groupSessionId: string;
    readonly groupTitle: string;
    readonly groupTotalMatches: number;
    readonly isPrimary: boolean;
  };
  readonly onSelect: () => void;
};

export type ShellCommandCallbacks = {
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
  readonly onNewChat: () => void;
  readonly onOpenContext: () => void;
  readonly onOpenKvm: () => void;
  readonly onOpenApprovals: () => void;
  readonly onOpenManageTags: () => void;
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
    readonly streamerMode: boolean;
    readonly onToggleStreamerMode: () => void;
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
        "Chat usage & global budget",
        opts.onOpenContext,
      ],
      [
        "act-approvals",
        "Approvals & guardrails",
        "Pending requests & rules",
        opts.onOpenApprovals,
      ],
      [
        "act-tags",
        "Manage tags & labels",
        "Create, color, or remove tags",
        opts.onOpenManageTags,
      ],
      [
        "act-streamer-mode",
        opts.streamerMode ? "Turn off Streamer Mode" : "Turn on Streamer Mode",
        "Scramble sidebar chat titles (privacy)",
        opts.onToggleStreamerMode,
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
        "Appearance, alerts & about",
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

export function buildActiveTopicActions(
  opts: ChatActionHandlers & {
    readonly activeTopic: SessionMeta | undefined;
    readonly onClose: () => void;
  },
): PaletteItem[] {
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
    [
      "act-tags-current",
      `Tags for "${activeTopic.title}"`,
      "Assign or remove tags",
      run(opts.onEditTags),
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

export function buildSessionPaletteItems(opts: {
  readonly sessions: readonly SessionMeta[];
  readonly tags: readonly ChatTag[];
  readonly includeArchived: boolean;
  readonly selectedTagId: string | null;
  readonly onClose: () => void;
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
}): PaletteItem[] {
  const tagById = new Map(opts.tags.map((tag) => [tag.id, tag]));
  return opts.sessions
    .filter((s) => opts.includeArchived || s.archivedAt === null)
    .filter(
      (s) =>
        opts.selectedTagId === null || s.tagIds.includes(opts.selectedTagId),
    )
    .map((session) => {
      const sessionTags = session.tagIds.flatMap((id) => {
        const found = tagById.get(id);
        return found === undefined ? [] : [found];
      });
      const updatedLabel = formatRelativeHitDate(session.updatedAt);
      const searchParts = [
        session.kind === "home" ? "Home" : session.title,
        ...sessionTags.map((t) => t.name),
        session.externalSource ?? "",
      ];
      return {
        id: `sess-${session.id}`,
        group: "chats",
        section: "Chats",
        label: session.kind === "home" ? "Home" : session.title,
        hint: updatedLabel,
        searchText: searchParts.join(" "),
        sessionId: session.id,
        sessionTags,
        ...(session.externalSource === undefined
          ? {}
          : { externalSource: session.externalSource }),
        archived: session.archivedAt !== null,
        pinned: session.kind !== "home" && session.pinned,
        updatedLabel,
        onSelect: () => {
          opts.onClose();
          opts.onNavigateSession(session.id);
        },
      };
    });
}

export function buildGroupedMessageItems(opts: {
  readonly hits: readonly MessageSearchHit[];
  readonly sessionsById: ReadonlyMap<string, SessionMeta>;
  readonly tagsById: ReadonlyMap<string, ChatTag>;
  readonly selectedTagId: string | null;
  readonly expandedSessions: ReadonlySet<string>;
  readonly onClose: () => void;
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
}): { readonly items: readonly PaletteItem[]; readonly groupCount: number } {
  const { selectedTagId } = opts;
  const filteredHits =
    selectedTagId === null
      ? opts.hits
      : opts.hits.filter(
          (h) =>
            opts.sessionsById
              .get(h.sessionId)
              ?.tagIds.includes(selectedTagId) === true,
        );
  const groups = groupMessageHitsBySession(filteredHits);
  const items: PaletteItem[] = [];

  for (const group of groups) {
    const sess = opts.sessionsById.get(group.sessionId);
    const sessionTags =
      sess?.tagIds.flatMap((id) => {
        const t = opts.tagsById.get(id);
        return t === undefined ? [] : [t];
      }) ?? [];
    const groupTitle =
      group.sessionKind === "home" ? "Home" : group.sessionTitle;
    const expanded = opts.expandedSessions.has(group.sessionId);
    const visibleHits = expanded
      ? [group.primaryHit, ...group.extraHits]
      : [group.primaryHit];

    for (const [idx, hit] of visibleHits.entries()) {
      items.push({
        id: `msg-${hit.sessionId}-${hit.messageId}`,
        group: "messages",
        section: "Messages",
        label: groupTitle,
        hint: "",
        sessionId: hit.sessionId,
        sessionTags,
        ...(sess?.externalSource === undefined
          ? {}
          : { externalSource: sess.externalSource }),
        archived: group.archived,
        messageHit: {
          role: hit.role,
          dateLabel: formatRelativeHitDate(hit.createdAt),
          snippetSegments: parseSnippetSegments(hit.snippet),
          groupSessionId: group.sessionId,
          groupTitle,
          groupTotalMatches: group.totalMatches,
          isPrimary: idx === 0,
        },
        onSelect: () => {
          opts.onClose();
          opts.onNavigateSession(hit.sessionId, hit.messageId);
        },
      });
    }
  }
  return { items, groupCount: groups.length };
}
