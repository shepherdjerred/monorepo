import {
  ConsoleCommandPalette,
  ConsoleShell,
  ShortcutSheet,
  SidebarGroup,
  SidebarItem,
  ToastProvider,
  createCommandPaletteStore,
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
import { useQuery } from "@tanstack/react-query";
import { TextSearchIcon } from "lucide-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { outboxListInput, useAdminOverview } from "./api.ts";
import { Loaded } from "@shepherdjerred/loaded";
import {
  formatSenderCount,
  parseOutboxFilter,
  type OutboxFilter,
  type StatusFilter,
} from "./format.ts";
import { focusSearchOrQueue } from "./nav-state.ts";
import { MailLink } from "./router-link.tsx";
import { useOutboxSearch } from "./outbox-search.ts";
import {
  OUTBOX_ITEMS,
  SENDER_ITEMS,
  buildMailPaletteSections,
  createMailShortcutRegistry,
  registerMailShortcuts,
} from "./shortcuts.ts";
import { themeStore } from "./theme.ts";
import { useTRPC } from "./trpc.ts";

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
  const trpc = useTRPC();
  const location = useLocation();
  const navigate = useNavigate();
  const outboxSearchState = useOutboxSearch();
  const filter = parseOutboxFilter(outboxSearchState);
  const offset = outboxSearchState.offset ?? 0;
  const overview = Loaded.getOrElse(
    Loaded.fromQuery(useAdminOverview()),
    undefined,
  );
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcuts] = useState(createMailShortcutRegistry);

  const openShortcuts = useCallback((): void => {
    setShortcutsOpen(true);
  }, []);

  const triggerSearch = useCallback((): void => {
    const focused = focusSearchOrQueue();
    if (!focused && location.pathname !== "/") {
      void navigate({ to: "/" });
    }
  }, [location.pathname, navigate]);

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

  // React 19 ref cleanup callback wires `shortcuts` without `useEffect`.
  const shortcutsRef = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node === null) return;
      return registerMailShortcuts(shortcuts, {
        navigate: onPaletteNavigate,
        focusSearch: triggerSearch,
        openShortcuts,
      });
    },
    [shortcuts, onPaletteNavigate, triggerSearch, openShortcuts],
  );

  // Read already-loaded outbox messages from the TanStack Query cache for local ⌘K search.
  const cachedCurrentMessages = useQuery({
    ...trpc.messages.list.queryOptions(outboxListInput(filter, offset)),
    enabled: false,
  });
  const cachedAllMessages = useQuery({
    ...trpc.messages.list.queryOptions(outboxListInput({})),
    enabled: false,
  });

  const localSections = useMemo<PaletteSections<undefined>>(
    () =>
      buildMailPaletteSections({
        messages: [
          ...(cachedCurrentMessages.data?.items ?? []),
          ...(cachedAllMessages.data?.items ?? []),
        ],
        onNavigate: onPaletteNavigate,
      }),
    [
      cachedCurrentMessages.data?.items,
      cachedAllMessages.data?.items,
      onPaletteNavigate,
    ],
  );

  return (
    <ToastProvider>
      <span ref={shortcutsRef} hidden />
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="mail"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        onOpenShortcuts={openShortcuts}
        onNavigate={onPaletteNavigate}
        label={PALETTE_LABEL}
      />
      <ShortcutSheet
        registry={shortcuts}
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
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
    </ToastProvider>
  );
}
