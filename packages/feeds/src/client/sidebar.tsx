import { useCallback, useMemo, type MouseEvent, type ReactNode } from "react";
import {
  ActivityIcon,
  CheckCheckIcon,
  FolderIcon,
  InboxIcon,
  ListIcon,
  PlusIcon,
  RefreshCwIcon,
  StarIcon,
} from "lucide-react";
import {
  Button,
  ConsoleCommandPalette,
  ConsoleShell,
  createCommandPaletteStore,
  createPlatformSearchFetcher,
  HeaderBar,
  RelativeTime,
  SidebarGroup,
  SidebarItem,
  Tabs,
  type PaletteSections,
  type SidebarLinkProps,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import {
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import type {
  CategorySummary,
  SummaryResponse,
} from "@shepherdjerred/feeds/shared/contract.ts";
import { isSameNavTarget, routeHref, type Route } from "./model.ts";

const APPS = CONSOLE_LINKS.map(({ label, url, group }) => ({
  label,
  url,
  group,
}));

const CURRENT_APP = { label: "Feeds", mark: "R" } as const;
const PALETTE_LABEL = "Search Feeds and platform";
const paletteStore = createCommandPaletteStore();
const hubSearch = createPlatformSearchFetcher(PLATFORM_SURFACES);

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

function makeLinkRenderer(
  onNavigate: ((href: string) => void) | undefined,
  close: (() => void) | undefined,
): ((props: SidebarLinkProps) => React.JSX.Element) | undefined {
  if (onNavigate === undefined) return undefined;
  return function renderNavLink({
    href,
    className,
    "aria-current": ariaCurrent,
    children,
  }: SidebarLinkProps): React.JSX.Element {
    return (
      <a
        href={href}
        className={className}
        aria-current={ariaCurrent}
        onClick={(event) => {
          if (isPlainLeftClick(event)) {
            event.preventDefault();
            onNavigate(href);
            close?.();
          }
        }}
      >
        {children}
      </a>
    );
  };
}

function countProp(value: number | undefined): { readonly count?: number } {
  return value === undefined ? {} : { count: value };
}

export type FeedsShellProps = {
  readonly summary: SummaryResponse | undefined;
  readonly route: Route | undefined;
  readonly theme: ThemeStore;
  readonly onNavigate?: ((href: string) => void) | undefined;
  readonly children: ReactNode;
};

function makeFeedsNav(
  summary: SummaryResponse | undefined,
  route: Route | undefined,
  onNavigate: ((href: string) => void) | undefined,
): (close?: () => void) => React.JSX.Element {
  return (close) => (
    <FeedsNav
      summary={summary}
      route={route}
      onNavigate={onNavigate}
      close={close}
    />
  );
}

/** The app frame: sidebar and phone drawer share one declared navigation. */
export function FeedsShell({
  summary,
  route,
  theme,
  onNavigate,
  children,
}: FeedsShellProps): React.JSX.Element {
  const handleNavigate = useCallback(
    (href: string): void => {
      if (onNavigate !== undefined && href.startsWith("/")) {
        onNavigate(href);
      } else if ("location" in globalThis) {
        globalThis.location.assign(href);
      }
    },
    [onNavigate],
  );
  const summaryCategories = summary?.categories;
  const localSections = useMemo<PaletteSections<undefined>>(() => {
    const categories: readonly CategorySummary[] = summaryCategories ?? [];
    return [
      {
        heading: "Views",
        items: [
          {
            id: "feeds:unread",
            label: "Unread",
            detail: "/",
            icon: InboxIcon,
            href: "/",
            run: () => {
              handleNavigate("/");
            },
          },
          {
            id: "feeds:all",
            label: "All entries",
            detail: "/all",
            icon: ListIcon,
            href: "/all",
            run: () => {
              handleNavigate("/all");
            },
          },
          {
            id: "feeds:starred",
            label: "Starred",
            detail: "/starred",
            icon: StarIcon,
            href: "/starred",
            run: () => {
              handleNavigate("/starred");
            },
          },
          {
            id: "feeds:auto-read",
            label: "Auto-read",
            detail: "/auto-read",
            icon: CheckCheckIcon,
            href: "/auto-read",
            run: () => {
              handleNavigate("/auto-read");
            },
          },
          {
            id: "feeds:health",
            label: "Feeds & Health",
            detail: "/feeds",
            icon: ActivityIcon,
            href: "/feeds",
            run: () => {
              handleNavigate("/feeds");
            },
          },
        ],
      },
      ...(categories.length === 0
        ? []
        : [
            {
              heading: "Categories",
              items: categories.map((category) => {
                const href = `/category/${encodeURIComponent(category.label)}`;
                return {
                  id: `feeds:cat:${String(category.id)}`,
                  label: category.label,
                  detail: `${String(category.unreadCount)} unread`,
                  icon: FolderIcon,
                  href,
                  run: () => {
                    handleNavigate(href);
                  },
                };
              }),
            },
          ]),
    ];
  }, [summaryCategories, handleNavigate]);
  return (
    <>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="feeds"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubSearch}
        onNavigate={handleNavigate}
        label={PALETTE_LABEL}
      />
      <ConsoleShell
        app={CURRENT_APP}
        currentAppId="feeds"
        apps={APPS}
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        navLabel="Feeds navigation"
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        nav={makeFeedsNav(summary, route, onNavigate)}
      >
        {children}
      </ConsoleShell>
    </>
  );
}

function FeedsNav({
  summary,
  route,
  onNavigate,
  close,
}: {
  readonly summary: SummaryResponse | undefined;
  readonly route: Route | undefined;
  readonly onNavigate: ((href: string) => void) | undefined;
  readonly close: (() => void) | undefined;
}): React.JSX.Element {
  const categories: readonly CategorySummary[] = summary?.categories ?? [];
  const failingCount =
    summary !== undefined && summary.stats.failingFeeds > 0
      ? summary.stats.failingFeeds
      : undefined;
  const renderLink = makeLinkRenderer(onNavigate, close);
  const linkProp = renderLink === undefined ? {} : { renderLink };

  return (
    <>
      <SidebarGroup label="Views">
        <SidebarItem
          href="/"
          label="Unread"
          icon={InboxIcon}
          {...countProp(summary?.views.unread)}
          current={isSameNavTarget(route, { kind: "entries", view: "unread" })}
          {...linkProp}
        />
        <SidebarItem
          href="/all"
          label="All"
          icon={ListIcon}
          current={isSameNavTarget(route, { kind: "entries", view: "all" })}
          {...linkProp}
        />
        <SidebarItem
          href="/starred"
          label="Starred"
          icon={StarIcon}
          {...countProp(summary?.views.starred)}
          current={isSameNavTarget(route, { kind: "entries", view: "starred" })}
          {...linkProp}
        />
        <SidebarItem
          href="/auto-read"
          label="Auto-read"
          icon={CheckCheckIcon}
          {...countProp(summary?.views.autoRead)}
          current={isSameNavTarget(route, {
            kind: "entries",
            view: "auto-read",
          })}
          {...linkProp}
        />
        <SidebarItem
          href="/feeds"
          label="Feeds & Health"
          icon={ActivityIcon}
          {...countProp(failingCount)}
          current={isSameNavTarget(route, { kind: "feeds" })}
          {...linkProp}
        />
      </SidebarGroup>
      {categories.length === 0 ? null : (
        <SidebarGroup label="Categories">
          {categories.map((category) => (
            <SidebarItem
              key={category.id}
              href={`/category/${encodeURIComponent(category.label)}`}
              label={category.label}
              icon={FolderIcon}
              count={category.unreadCount}
              current={isSameNavTarget(route, {
                kind: "entries",
                view: "unread",
                category: category.label,
              })}
              {...linkProp}
            />
          ))}
        </SidebarGroup>
      )}
    </>
  );
}

function headerActions(options: {
  readonly route: Route | undefined;
  readonly hasEntries: boolean;
  readonly isRefreshing: boolean;
  readonly isMarkingRead: boolean;
  readonly onRefresh: () => void;
  readonly onMarkViewRead: () => void;
  readonly onAddFeed: () => void;
}): React.JSX.Element | undefined {
  if (options.route === undefined) return undefined;
  if (options.route.kind === "feeds") {
    return (
      <>
        <Button
          type="button"
          disabled={options.isRefreshing}
          onClick={options.onRefresh}
        >
          <RefreshCwIcon aria-hidden="true" />
          {options.isRefreshing ? "Refreshing…" : "Refresh now"}
        </Button>
        <Button type="button" variant="primary" onClick={options.onAddFeed}>
          <PlusIcon aria-hidden="true" />
          Add feed
        </Button>
      </>
    );
  }
  return (
    <>
      <Button
        type="button"
        disabled={!options.hasEntries || options.isMarkingRead}
        onClick={options.onMarkViewRead}
      >
        <CheckCheckIcon aria-hidden="true" />
        {options.isMarkingRead ? "Marking…" : "Mark view read"}
      </Button>
      <Button
        type="button"
        variant="primary"
        disabled={options.isRefreshing}
        onClick={options.onRefresh}
      >
        <RefreshCwIcon aria-hidden="true" />
        {options.isRefreshing ? "Refreshing…" : "Refresh now"}
      </Button>
    </>
  );
}

export function FeedsHeader({
  title,
  route,
  summary,
  query,
  hasEntries,
  isRefreshing,
  isMarkingRead,
  onNavigate,
  onRefresh,
  onMarkViewRead,
  onAddFeed,
}: {
  readonly title: string;
  readonly route: Route | undefined;
  readonly summary: SummaryResponse | undefined;
  readonly query: string;
  readonly hasEntries: boolean;
  readonly isRefreshing: boolean;
  readonly isMarkingRead: boolean;
  readonly onNavigate: (href: string) => void;
  readonly onRefresh: () => void;
  readonly onMarkViewRead: () => void;
  readonly onAddFeed: () => void;
}): React.JSX.Element {
  const category = route?.kind === "entries" ? route.category : undefined;
  const catSummary =
    category === undefined
      ? undefined
      : summary?.categories.find((cat) => cat.label === category);
  const tabs =
    category !== undefined && route?.kind === "entries" ? (
      <Tabs
        label="Category entries"
        options={[
          {
            value: "unread",
            label: "Unread",
            ...(catSummary === undefined
              ? {}
              : { count: catSummary.unreadCount }),
          },
          { value: "all", label: "All" },
        ]}
        value={route.view === "all" ? "all" : "unread"}
        onChange={(nextView) => {
          onNavigate(
            routeHref({ kind: "entries", view: nextView, category }, query),
          );
        }}
      />
    ) : undefined;
  const lastPolledAt = summary?.stats.lastPolledAt;
  const meta =
    summary === undefined ? undefined : lastPolledAt === null ||
      lastPolledAt === undefined ? (
      "Last polled never"
    ) : (
      <>
        Last polled <RelativeTime value={lastPolledAt * 1000} />
      </>
    );

  return (
    <HeaderBar
      title={title}
      tabs={tabs}
      meta={meta}
      actions={headerActions({
        route,
        hasEntries,
        isRefreshing,
        isMarkingRead,
        onRefresh,
        onMarkViewRead,
        onAddFeed,
      })}
    />
  );
}
