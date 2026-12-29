import {
  createShortcutRegistry,
  type PaletteCommand,
  type PaletteSections,
  type ShortcutRegistry,
} from "@shepherdjerred/console-ui";
import {
  formatMailClientLabel,
  type AdminMessageSummary,
  type AdminOverviewResponse,
} from "@shepherdjerred/mail/shared/contract.ts";
import {
  ActivityIcon,
  BellIcon,
  BugIcon,
  CircleAlertIcon,
  ClockIcon,
  FilmIcon,
  InboxIcon,
  MailIcon,
  MessageSquareIcon,
  SendIcon,
  TvIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";

import {
  formatRecipientsCompact,
  messageStatusLabel,
  type StatusFilter,
} from "./format.ts";

export function createMailShortcutRegistry(): ShortcutRegistry {
  return createShortcutRegistry({
    groups: ["Navigation", "Outbox", "General"],
  });
}

export const mailShortcuts = createMailShortcutRegistry();

type OutboxNavSpec = {
  readonly label: string;
  readonly href: string;
  readonly status: StatusFilter | undefined;
  readonly icon: LucideIcon;
  readonly count?: (overview: AdminOverviewResponse) => number | undefined;
};

type SenderNavSpec = {
  readonly clientId: string;
  readonly label: string;
  readonly href: string;
  readonly icon: LucideIcon;
};

export const OUTBOX_ITEMS: readonly OutboxNavSpec[] = [
  {
    label: "All messages",
    href: "/",
    status: undefined,
    icon: InboxIcon,
  },
  {
    label: "Queued & retrying",
    href: "/?status=active",
    status: "active",
    icon: ClockIcon,
    count: (overview) =>
      overview.counts.active > 0 ? overview.counts.active : undefined,
  },
  {
    label: "Sent",
    href: "/?status=sent",
    status: "sent",
    icon: SendIcon,
  },
  {
    label: "Failed",
    href: "/?status=failed",
    status: "failed",
    icon: CircleAlertIcon,
    count: (overview) =>
      overview.counts.failed > 0 ? overview.counts.failed : undefined,
  },
];

export const SENDER_ITEMS: readonly SenderNavSpec[] = [
  {
    clientId: "alert-dashboard",
    label: "Hub",
    href: "/?client=alert-dashboard",
    icon: ActivityIcon,
  },
  { clientId: "media", label: "Media", href: "/?client=media", icon: FilmIcon },
  {
    clientId: "temporal",
    label: "Temporal",
    href: "/?client=temporal",
    icon: WorkflowIcon,
  },
  {
    clientId: "alertmanager",
    label: "Alertmanager",
    href: "/?client=alertmanager",
    icon: BellIcon,
  },
  {
    clientId: "storm-forum-prod",
    label: "Storm Forum",
    href: "/?client=storm-forum-prod",
    icon: MessageSquareIcon,
  },
  {
    clientId: "errors",
    label: "Errors",
    href: "/?client=errors",
    icon: BugIcon,
  },
  { clientId: "seerr", label: "Seerr", href: "/?client=seerr", icon: TvIcon },
];

const OUTBOX_NAV_SHORTCUTS = [
  {
    id: "nav-all",
    keys: "g a",
    description: "Go to All messages",
    href: "/",
  },
  {
    id: "nav-active",
    keys: "g q",
    description: "Go to Queued & retrying",
    href: "/?status=active",
  },
  {
    id: "nav-sent",
    keys: "g s",
    description: "Go to Sent",
    href: "/?status=sent",
  },
  {
    id: "nav-failed",
    keys: "g f",
    description: "Go to Failed",
    href: "/?status=failed",
  },
] as const;

/**
 * Registers Mail's global keyboard shortcuts on `registry` and returns its
 * cleanup function. Wire through a React ref callback (no `useEffect`).
 */
export function registerMailShortcuts(
  registry: ShortcutRegistry,
  handlers: {
    readonly navigate: (href: string) => void;
    readonly focusSearch: () => void;
    readonly openShortcuts: () => void;
  },
): () => void {
  return registry.register([
    ...OUTBOX_NAV_SHORTCUTS.map((item) => ({
      id: item.id,
      keys: item.keys,
      description: item.description,
      group: "Navigation",
      run: () => {
        handlers.navigate(item.href);
      },
    })),
    {
      id: "outbox-next-row",
      keys: "j",
      description: "Next message row",
      group: "Outbox",
    },
    {
      id: "outbox-prev-row",
      keys: "k",
      description: "Previous message row",
      group: "Outbox",
    },
    {
      id: "preview-prev-message",
      keys: "[",
      description: "Previous message in preview",
      group: "Outbox",
    },
    {
      id: "preview-next-message",
      keys: "]",
      description: "Next message in preview",
      group: "Outbox",
    },
    {
      id: "focus-search",
      keys: "/",
      description: "Focus outbox search",
      group: "General",
      run: () => {
        handlers.focusSearch();
      },
    },
    {
      id: "command-palette",
      keys: "Mod+K",
      description: "Open command palette",
      group: "General",
    },
    {
      id: "help",
      keys: "?",
      description: "Keyboard shortcuts",
      group: "General",
      run: () => {
        handlers.openShortcuts();
      },
    },
  ]);
}

const MAX_PALETTE_MESSAGES = 30;

/**
 * Builds local `⌘K` command palette sections: Outbox views, Senders, and
 * loaded Messages searchable by subject, recipient, ID, tag, sender, or status.
 */
export function buildMailPaletteSections({
  messages,
  onNavigate,
}: {
  readonly messages: readonly AdminMessageSummary[];
  readonly onNavigate: (href: string) => void;
}): PaletteSections<undefined> {
  const sections: {
    readonly heading: string;
    readonly items: readonly PaletteCommand<undefined>[];
  }[] = [
    {
      heading: "Outbox",
      items: OUTBOX_ITEMS.map((item) => ({
        id: `mail:outbox:${item.href}`,
        label: item.label,
        detail: item.href,
        icon: item.icon,
        href: item.href,
        run: () => {
          onNavigate(item.href);
        },
      })),
    },
    {
      heading: "Senders",
      items: SENDER_ITEMS.map((sender) => ({
        id: `mail:sender:${sender.clientId}`,
        label: sender.label,
        detail: sender.clientId,
        icon: sender.icon,
        href: sender.href,
        run: () => {
          onNavigate(sender.href);
        },
      })),
    },
  ];

  const seen = new Set<string>();
  const uniqueMessages: AdminMessageSummary[] = [];
  for (const message of messages) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    uniqueMessages.push(message);
    if (uniqueMessages.length >= MAX_PALETTE_MESSAGES) break;
  }

  if (uniqueMessages.length > 0) {
    sections.push({
      heading: "Messages",
      items: uniqueMessages.map((message) => {
        const href = `/messages/${encodeURIComponent(message.id)}`;
        const subject =
          message.subject.length > 0 ? message.subject : "(no subject)";
        const sender = formatMailClientLabel(message.clientId);
        const status = messageStatusLabel(message.status);
        const recipients = formatRecipientsCompact(message.recipients);
        return {
          id: `mail:message:${message.id}`,
          label: subject,
          detail: `${sender} · ${status} · ${recipients}`,
          keywords: [
            message.id,
            message.subject,
            message.clientId,
            sender,
            message.status,
            status,
            message.tag ?? "",
            ...message.recipients,
          ].join(" "),
          icon: MailIcon,
          href,
          run: () => {
            onNavigate(href);
          },
        };
      }),
    });
  }

  return sections;
}
