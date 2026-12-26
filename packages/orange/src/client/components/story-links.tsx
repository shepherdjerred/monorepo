import type {
  StoryMirrorLink,
  XMirrorPreference,
} from "@shepherdjerred/orange/shared/categories.ts";
import {
  buildArchiveUrl,
  hnItemUrl,
  isXStatusUrl,
  rewriteXUrl,
} from "@shepherdjerred/orange/shared/links.ts";
import type { ArchiveProvider } from "@shepherdjerred/orange/shared/types.ts";
import { trackOrangeEvent } from "@shepherdjerred/orange/client/lib/analytics.ts";

type ReaderLink = {
  readonly kind: "gift" | "archive" | "read" | "abstract";
  readonly label: string;
  readonly href: string;
  readonly title: string;
};

export type StoryLinkPrefs = {
  readonly archiveProvider: ArchiveProvider;
  readonly xMirrorPreference: XMirrorPreference;
};

type LinkedStory = {
  readonly id: number;
  readonly url: string | null;
  readonly mirrors?: readonly StoryMirrorLink[] | undefined;
};

/** The alternate places to read a story, at most one of each kind. */
export function readerLinks(
  story: LinkedStory,
  prefs: StoryLinkPrefs,
): ReaderLink[] {
  const { url } = story;
  if (url === null) return [];
  const mirrors = story.mirrors ?? [];
  const find = (...kinds: readonly StoryMirrorLink["kind"][]) =>
    mirrors.find((mirror) => kinds.includes(mirror.kind));
  const links: ReaderLink[] = [];

  const gift = find("gift");
  if (gift !== undefined) {
    links.push({
      kind: "gift",
      label: "gift link",
      href: gift.url,
      title: "Gift link shared in the comments",
    });
  }
  if (isXStatusUrl(url) && prefs.xMirrorPreference === "original") {
    links.push({
      kind: "read",
      label: "read",
      href: rewriteXUrl(url, "xcancel"),
      title: "Read on xcancel.com without an account",
    });
  }
  const abstract = find("arxiv_abs");
  if (abstract !== undefined && abstract.url !== url) {
    links.push({
      kind: "abstract",
      label: "abstract",
      href: abstract.url,
      title: "arXiv abstract",
    });
  }
  const found = find("archive", "wayback");
  const archiveHref =
    prefs.archiveProvider === "none"
      ? null
      : (found?.url ?? buildArchiveUrl(url, prefs.archiveProvider));
  if (archiveHref !== null) {
    links.push({
      kind: "archive",
      label: "archive",
      href: archiveHref,
      title:
        found === undefined ? "Look for an archived copy" : "Archived copy",
    });
  }
  return links;
}

/** Where a story title goes, honoring the viewer's X link preference. */
export function storyHref(url: string, prefs: StoryLinkPrefs): string {
  return rewriteXUrl(url, prefs.xMirrorPreference);
}

export function ExternalStoryLinks(props: {
  readonly story: LinkedStory;
  readonly prefs: StoryLinkPrefs;
  readonly hnLabel: string;
}) {
  return (
    <>
      {readerLinks(props.story, props.prefs).map((link) => (
        <span key={link.kind} className="hn-reader-link">
          <span aria-hidden="true">|</span>
          <a
            href={link.href}
            title={link.title}
            rel="noopener noreferrer"
            target="_blank"
            onClick={() => {
              trackOrangeEvent("orange:mirror_opened", { kind: link.kind });
            }}
          >
            {link.label}
          </a>
        </span>
      ))}
      <span aria-hidden="true">|</span>
      <a
        href={hnItemUrl(props.story.id)}
        rel="noopener noreferrer"
        target="_blank"
      >
        {props.hnLabel}
      </a>
    </>
  );
}
