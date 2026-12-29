import {
  ActivityIcon,
  CheckCheckIcon,
  FolderIcon,
  InboxIcon,
  ListIcon,
  RssIcon,
  StarIcon,
} from "lucide-react";
import type { PaletteSections } from "@shepherdjerred/console-ui";
import { routeTitle, type Route } from "./model.ts";

type PaletteCategory = {
  readonly id: number;
  readonly label: string;
  readonly unreadCount: number;
};

type PaletteFeed = {
  readonly id: number;
  readonly title: string;
  readonly category: string;
  readonly displayUrl: string;
  readonly unreadCount: number;
};

export function pageDocumentTitle(
  route: Route | undefined,
  feeds?: readonly Pick<PaletteFeed, "id" | "title">[],
): string {
  if (route === undefined) return "Not found · Feeds";
  return `${routeTitle(route, feeds)} · Feeds`;
}

export function buildFeedsPaletteSections(options: {
  readonly categories: readonly PaletteCategory[];
  readonly feeds: readonly PaletteFeed[];
  readonly onNavigate: (href: string) => void;
}): PaletteSections<undefined> {
  const { categories, feeds, onNavigate } = options;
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
            onNavigate("/");
          },
        },
        {
          id: "feeds:all",
          label: "All entries",
          detail: "/all",
          icon: ListIcon,
          href: "/all",
          run: () => {
            onNavigate("/all");
          },
        },
        {
          id: "feeds:starred",
          label: "Starred",
          detail: "/starred",
          icon: StarIcon,
          href: "/starred",
          run: () => {
            onNavigate("/starred");
          },
        },
        {
          id: "feeds:auto-read",
          label: "Auto-read",
          detail: "/auto-read",
          icon: CheckCheckIcon,
          href: "/auto-read",
          run: () => {
            onNavigate("/auto-read");
          },
        },
        {
          id: "feeds:health",
          label: "Feeds & Health",
          detail: "/feeds",
          icon: ActivityIcon,
          href: "/feeds",
          run: () => {
            onNavigate("/feeds");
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
                  onNavigate(href);
                },
              };
            }),
          },
        ]),
    ...(feeds.length === 0
      ? []
      : [
          {
            heading: "Feeds",
            items: feeds.map((feed) => {
              const href = `/feed/${String(feed.id)}`;
              const detail =
                feed.unreadCount > 0
                  ? `${feed.category} · ${String(feed.unreadCount)} unread`
                  : feed.category;
              return {
                id: `feeds:feed:${String(feed.id)}`,
                label: feed.title,
                detail,
                keywords: `${feed.category} ${feed.displayUrl}`,
                icon: RssIcon,
                href,
                run: () => {
                  onNavigate(href);
                },
              };
            }),
          },
        ]),
  ];
}
