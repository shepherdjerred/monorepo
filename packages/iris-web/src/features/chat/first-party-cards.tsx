import {
  extractFirstPartyLinks,
  type ParsedFirstPartyLink,
} from "@shepherdjerred/iris-ui/first-party-links";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTRPC } from "#src/sync/trpc.ts";

const COPY_FEEDBACK_MS = 1400;

type CardItem = {
  readonly url: string;
  readonly service: ParsedFirstPartyLink["service"];
  readonly serviceLabel: string;
  readonly key: string;
  readonly title: string;
  readonly status?: string;
  readonly statusTone?: "neutral" | "accent" | "success" | "warn" | "danger";
  readonly meta?: string;
};

type CopyState = "idle" | "copied" | "failed";

function buildPreviewCards(
  links: readonly ParsedFirstPartyLink[],
  liveItems: readonly CardItem[] | undefined,
): readonly CardItem[] {
  const liveByUrl = new Map((liveItems ?? []).map((item) => [item.url, item]));
  const cards: CardItem[] = [];
  for (const link of links) {
    const live = liveByUrl.get(link.url);
    if (live === undefined) {
      cards.push({
        url: link.url,
        service: link.service,
        serviceLabel: link.serviceLabel,
        key: link.key,
        title: `${link.serviceLabel} ${link.subtitle} (${link.key})`,
      });
    } else {
      cards.push(live);
    }
  }
  return cards;
}

function FirstPartySkeletonCard({
  link,
}: {
  readonly link: ParsedFirstPartyLink;
}) {
  return (
    <div
      className="iris-fp-card iris-fp-card-skeleton iris-chat-skeleton"
      data-service={link.service}
      aria-hidden="true"
    >
      <div className="iris-fp-card-top">
        <span className="iris-fp-chip-badge">{link.serviceLabel}</span>
        <span className="iris-fp-card-key">{link.key}</span>
        <span className="iris-chat-skeleton-bar iris-fp-skeleton-pill" />
        <span className="iris-fp-card-spacer" />
      </div>
      <span className="iris-chat-skeleton-bar iris-fp-skeleton-title" />
      <span className="iris-chat-skeleton-bar iris-fp-skeleton-meta" />
    </div>
  );
}

function FirstPartyPreviewCard({ card }: { readonly card: CardItem }) {
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const [announcement, setAnnouncement] = useState("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAnnouncedRef = useRef("");

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );

  const scheduleReset = (nextState: CopyState, label: string) => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    setCopyState(nextState);
    const nextMessage =
      label === lastAnnouncedRef.current ? `${label}\u{A0}` : label;
    lastAnnouncedRef.current = nextMessage;
    setAnnouncement(nextMessage);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setCopyState("idle");
      setAnnouncement("");
    }, COPY_FEEDBACK_MS);
  };

  const copyKey = async () => {
    try {
      await navigator.clipboard.writeText(card.key);
      scheduleReset("copied", `Copied ${card.key}`);
    } catch {
      scheduleReset("failed", `Could not copy ${card.key}`);
    }
  };

  const handleCopyKey = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    void copyKey();
  };

  const copyTitle =
    copyState === "copied"
      ? "Copied"
      : copyState === "failed"
        ? "Copy failed"
        : `Copy ${card.key}`;

  return (
    <div className="iris-fp-card" data-service={card.service}>
      <div className="iris-fp-card-top">
        <span className="iris-fp-chip-badge">{card.serviceLabel}</span>
        <span className="iris-fp-card-key">{card.key}</span>
        {card.status === undefined ? null : (
          <span
            className="iris-fp-status"
            data-tone={card.statusTone ?? "neutral"}
          >
            {card.status}
          </span>
        )}
        <span className="iris-fp-card-spacer" />
        <button
          type="button"
          className="iris-fp-copy-btn"
          aria-label={`Copy ${card.key}`}
          data-iris-tooltip={copyTitle}
          data-copied={copyState === "copied" ? "true" : undefined}
          data-failed={copyState === "failed" ? "true" : undefined}
          onClick={handleCopyKey}
        >
          {copyState === "copied" ? (
            <Check size={12} aria-hidden="true" />
          ) : (
            <Copy size={12} aria-hidden="true" />
          )}
        </button>
        <ExternalLink
          size={12}
          aria-hidden="true"
          className="iris-fp-open-icon"
        />
      </div>
      <a
        href={card.url}
        target="_blank"
        rel="noopener noreferrer"
        className="iris-fp-card-link"
      >
        <span className="iris-fp-card-title">{card.title}</span>
      </a>
      {card.meta === undefined ? null : (
        <div className="iris-fp-card-meta">{card.meta}</div>
      )}
      <span className="visually-hidden" role="status">
        {announcement}
      </span>
    </div>
  );
}

export function FirstPartyPreviewStrip({
  markdown,
  isStreaming,
}: {
  readonly markdown: string;
  readonly isStreaming: boolean;
}) {
  const trpc = useTRPC();
  const links = useMemo(() => extractFirstPartyLinks(markdown, 6), [markdown]);
  const previewableLinks = useMemo(
    () => links.filter((l) => l.previewable),
    [links],
  );
  const previewableUrls = useMemo(
    () => previewableLinks.map((l) => l.url),
    [previewableLinks],
  );

  const previewsQuery = useQuery({
    ...trpc.host.previewLinks.queryOptions({ urls: previewableUrls }),
    enabled: !isStreaming && previewableUrls.length > 0,
    staleTime: 60_000,
    retry: false,
  });

  if (previewableLinks.length === 0) return null;

  const showSkeletons =
    previewsQuery.isLoading ||
    (isStreaming && previewsQuery.data === undefined);

  if (showSkeletons) {
    return (
      <div
        className="iris-fp-cards"
        role="group"
        aria-label="First-party previews"
        aria-busy="true"
      >
        {previewableLinks.map((link) => (
          <FirstPartySkeletonCard key={link.url} link={link} />
        ))}
      </div>
    );
  }

  const cards = buildPreviewCards(previewableLinks, previewsQuery.data);

  return (
    <div
      className="iris-fp-cards"
      role="group"
      aria-label="First-party previews"
    >
      {cards.map((card) => (
        <FirstPartyPreviewCard key={card.url} card={card} />
      ))}
    </div>
  );
}
