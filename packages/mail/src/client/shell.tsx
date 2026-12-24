import {
  ConsoleCommandPalette,
  ConsoleShell,
  createCommandPaletteStore,
  SidebarGroup,
  SidebarItem,
  type AppSwitcherEntry,
  type PaletteSections,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import {
  hubFederatedSearch,
  useHubRailStatus,
} from "@shepherdjerred/console-client";
import type { AdminOverviewResponse } from "@shepherdjerred/mail/shared/contract.ts";
import {
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ActivityIcon,
  BellIcon,
  BugIcon,
  CircleAlertIcon,
  ClockIcon,
  FilmIcon,
  InboxIcon,
  MessageSquareIcon,
  SendIcon,
  TextSearchIcon,
  TvIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useMemo,
  type ComponentProps,
  type ReactNode,
} from "react";

import { useAdminOverview } from "./api.ts";
import { Loaded } from "@shepherdjerred/loaded";
import {
  formatSenderCount,
  parseOutboxFilter,
  type OutboxFilter,
  type StatusFilter,
} from "./format.ts";
import { focusSearchOrQueue, isSlashSearchShortcut } from "./nav-state.ts";
import { MailLink } from "./router-link.tsx";
import { useOutboxSearch } from "./outbox-search.ts";
import { themeStore } from "./theme.ts";

export const CURRENT_APP = { label: "Mail", mark: "M" } as const;

export const SWITCHER_APPS: readonly AppSwitcherEntry[] = CONSOLE_LINKS.map(
  (link) => ({
    label: link.label,
    url: link.url,
    group: link.group,
  }),
);

/**
 * `Sidebar` renders `<nav aria-label={navLabel}>`. Keep `"navigation"` out of
 * `navLabel` so assistive technology announces `"Primary, navigation"` rather
 * than `"Primary navigation, navigation"`.
 */
const PRIMARY_NAV_LABEL = "Primary";
const SEARCH_LABEL = "Search outbox";
const PALETTE_LABEL = "Search Mail and platform";
const paletteStore = createCommandPaletteStore();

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

const OUTBOX_ITEMS: readonly OutboxNavSpec[] = [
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
  {
    clientId: "media",
    label: "Media",
    href: "/?client=media",
    icon: FilmIcon,
  },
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
  {
    clientId: "seerr",
    label: "Seerr",
    href: "/?client=seerr",
    icon: TvIcon,
  },
];

export function isOutboxItemCurrent(
  pathname: string,
  filter: OutboxFilter,
  targetStatus: StatusFilter | undefined,
): boolean {
  return (
    pathname === "/" &&
    filter.client === undefined &&
    filter.status === targetStatus
  );
}

export function isSenderItemCurrent(
  pathname: string,
  filter: OutboxFilter,
  clientId: string,
): boolean {
  return (
    pathname === "/" &&
    filter.status === undefined &&
    filter.client === clientId
  );
}

function MailNavGroups({
  pathname,
  filter,
  overview,
  onNavigate,
}: {
  readonly pathname: string;
  readonly filter: OutboxFilter;
  readonly overview: AdminOverviewResponse | undefined;
  readonly onNavigate?: () => void;
}): React.JSX.Element {
  const statsByClient = useMemo(() => {
    const map = new Map<string, AdminOverviewResponse["clients"][number]>();
    if (overview !== undefined) {
      for (const client of overview.clients) {
        map.set(client.clientId, client);
      }
    }
    return map;
  }, [overview]);

  const renderNavLink = useCallback<
    NonNullable<ComponentProps<typeof SidebarItem>["renderLink"]>
  >(
    ({ href, className, "aria-current": ariaCurrent, children }) => (
      <MailLink
        href={href}
        className={className}
        aria-current={ariaCurrent}
        onClick={onNavigate}
      >
        {children}
      </MailLink>
    ),
    [onNavigate],
  );

  return (
    <>
      <SidebarGroup label="Outbox">
        {OUTBOX_ITEMS.map((item) => {
          const count =
            overview === undefined || item.count === undefined
              ? undefined
              : item.count(overview);
          return (
            <SidebarItem
              key={item.href}
              href={item.href}
              label={item.label}
              icon={item.icon}
              current={isOutboxItemCurrent(pathname, filter, item.status)}
              {...(count === undefined ? {} : { count })}
              renderLink={renderNavLink}
            />
          );
        })}
      </SidebarGroup>
      <SidebarGroup label="Senders">
        {SENDER_ITEMS.map((sender) => {
          const count = formatSenderCount(statsByClient.get(sender.clientId));
          return (
            <SidebarItem
              key={sender.clientId}
              href={sender.href}
              label={sender.label}
              icon={sender.icon}
              current={isSenderItemCurrent(pathname, filter, sender.clientId)}
              {...(count === undefined ? {} : { count })}
              renderLink={renderNavLink}
            />
          );
        })}
      </SidebarGroup>
    </>
  );
}

function makeMailNav(
  pathname: string,
  filter: OutboxFilter,
  overview: AdminOverviewResponse | undefined,
): (close?: () => void) => React.JSX.Element {
  return (close) => (
    <MailNavGroups
      pathname={pathname}
      filter={filter}
      overview={overview}
      {...(close === undefined ? {} : { onNavigate: close })}
    />
  );
}

export function MailShell({
  theme = themeStore,
  children,
}: {
  readonly theme?: ThemeStore;
  readonly children: ReactNode;
}): React.JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();
  const filter = parseOutboxFilter(useOutboxSearch());
  const overview = Loaded.getOrElse(
    Loaded.fromQuery(useAdminOverview()),
    undefined,
  );

  const triggerSearch = useCallback((): void => {
    const focused = focusSearchOrQueue();
    if (!focused && location.pathname !== "/") {
      void navigate({ to: "/" });
    }
  }, [location.pathname, navigate]);

  // A ref callback owns the listener's lifetime without an effect; it
  // re-attaches when `triggerSearch` changes.
  const listenForSlash = useCallback(
    (root: HTMLDivElement | null) => {
      if (root === null) return;
      const onKeyDown = (event: KeyboardEvent): void => {
        if (
          !isSlashSearchShortcut({
            key: event.key,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            isComposing: event.isComposing,
            target: event.target,
          })
        ) {
          return;
        }
        event.preventDefault();
        triggerSearch();
      };
      root.addEventListener("keydown", onKeyDown, true);
      return () => {
        root.removeEventListener("keydown", onKeyDown, true);
      };
    },
    [triggerSearch],
  );

  const railStatus = useHubRailStatus();
  const onPaletteNavigate = useCallback(
    (href: string): void => {
      if (href.startsWith("/")) {
        void navigate({ href });
      } else if ("location" in globalThis) {
        globalThis.location.assign(href);
      }
    },
    [navigate],
  );
  const localSections = useMemo<PaletteSections<undefined>>(
    () => [
      {
        heading: "Outbox",
        items: OUTBOX_ITEMS.map((item) => ({
          id: `mail:outbox:${item.href}`,
          label: item.label,
          detail: item.href,
          icon: item.icon,
          href: item.href,
          run: () => {
            onPaletteNavigate(item.href);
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
            onPaletteNavigate(sender.href);
          },
        })),
      },
    ],
    [onPaletteNavigate],
  );

  return (
    <div className="mail-keys" ref={listenForSlash}>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="mail"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        onNavigate={onPaletteNavigate}
        label={PALETTE_LABEL}
      />
      <ConsoleShell
        app={CURRENT_APP}
        currentAppId="mail"
        apps={SWITCHER_APPS}
        surfaces={PLATFORM_SURFACES}
        {...(railStatus === undefined ? {} : { railStatus })}
        theme={theme}
        navLabel={PRIMARY_NAV_LABEL}
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        topBarActions={
          // The palette's button beside it is the plain magnifier; this one
          // goes to the outbox's own search field.
          <button
            type="button"
            className="ui-topbar-btn"
            aria-label={SEARCH_LABEL}
            title={`${SEARCH_LABEL} (/)`}
            aria-keyshortcuts="/"
            onClick={triggerSearch}
          >
            <TextSearchIcon aria-hidden="true" />
          </button>
        }
        nav={makeMailNav(location.pathname, filter, overview)}
      >
        {children}
      </ConsoleShell>
    </div>
  );
}
