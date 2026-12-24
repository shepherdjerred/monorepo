import type {
  StoryMirrorLink,
  TweetPreview,
} from "@shepherdjerred/orange/shared/categories.ts";
import type { UpstreamStory } from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import { isKnownPaywallDomain } from "./article-extractor.ts";
import { buildArxivAbsMirror, parseArxivPaperId } from "./domain-resolvers.ts";
import { buildXMirrors, parseXStatusUrl } from "./x-resolver.ts";

export type FixtureOutcome = {
  readonly body: string;
  readonly mirrors: readonly StoryMirrorLink[];
  readonly tweetPreview: TweetPreview | null;
};

const FIXTURE_STORY_PRESETS: Readonly<
  Record<
    number,
    { readonly excerpt: string; readonly mirrors: readonly StoryMirrorLink[] }
  >
> = {
  40_001_002: {
    excerpt:
      "Cloudflare details how XDP and eBPF programs classify and steer 70M HTTP requests per second across edge PoPs with bounded per-packet latency.",
    mirrors: [
      {
        kind: "archive",
        label: "archive",
        url: "https://archive.today/fixture-ebpf-packet-routing",
        sourceCommentId: null,
      },
      {
        kind: "wayback",
        label: "wayback",
        url: "https://web.archive.org/web/20260401000000/https://blog.cloudflare.com/ebpf-packet-routing",
        sourceCommentId: null,
      },
    ],
  },
  40_001_006: {
    excerpt:
      "Abstract: We introduce capacity-bounded token routing for sparse Mixture-of-Experts transformers, reducing p99 inference latency by 42% without quality regression.",
    mirrors: [buildArxivAbsMirror("2604.01420")],
  },
  40_001_008: {
    excerpt:
      "An operational guide to PostgreSQL autovacuum, transaction ID wraparound, visibility maps, and index bloat on high-churn transactional tables.",
    mirrors: [
      {
        kind: "gift",
        label: "gift link",
        url: "https://postgres.fm/blog/vacuum-internals?gift_code=fixture-vacuum-1",
        sourceCommentId: null,
      },
      {
        kind: "archive",
        label: "archive",
        url: "https://archive.ph/fixture-vacuum-internals",
        sourceCommentId: null,
      },
    ],
  },
};

function extractHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return "";
  }
}

function buildXFixture(
  story: UpstreamStory,
  url: string,
): FixtureOutcome | null {
  const xParsed = parseXStatusUrl(url);
  if (xParsed === null) return null;
  const text = `Fixture preview for ${story.title}: sharing benchmarks and engineering notes on how we simplified the pipeline.`;
  return {
    body: `@${xParsed.handle}: ${text}`,
    mirrors: buildXMirrors(xParsed),
    tweetPreview: {
      authorName: xParsed.handle,
      authorHandle: xParsed.handle,
      text,
      createdAt: "2026-04-01T12:00:00Z",
      likes: 428,
      reposts: 64,
      replies: 31,
      hasMedia: false,
      mediaAlt: null,
      isThread: false,
      source: "fixture",
    },
  };
}

function buildPaywallFixture(
  story: UpstreamStory,
  url: string,
): FixtureOutcome | null {
  if (!isKnownPaywallDomain(extractHost(url))) return null;
  const separator = url.includes("?") ? "&" : "?";
  return {
    body: `Fixture unlocked summary for ${story.title}.`,
    mirrors: [
      {
        kind: "gift",
        label: "gift link",
        url: `${url}${separator}gift_code=fixture-${String(story.id)}`,
        sourceCommentId: null,
      },
      {
        kind: "archive",
        label: "archive",
        url: `https://archive.today/fixture-${String(story.id)}`,
        sourceCommentId: null,
      },
    ],
    tweetPreview: null,
  };
}

export function buildFixtureOutcome(story: UpstreamStory): FixtureOutcome {
  const preset = FIXTURE_STORY_PRESETS[story.id];
  if (preset !== undefined) {
    return {
      body: preset.excerpt,
      mirrors: preset.mirrors,
      tweetPreview: null,
    };
  }
  if (story.url !== null) {
    const xFixture = buildXFixture(story, story.url);
    if (xFixture !== null) return xFixture;
    const arxiv = parseArxivPaperId(story.url);
    if (arxiv !== null) {
      return {
        body: `Fixture arXiv abstract for ${arxiv.paperId}: ${story.title}.`,
        mirrors: [buildArxivAbsMirror(arxiv.paperId)],
        tweetPreview: null,
      };
    }
    const paywall = buildPaywallFixture(story, story.url);
    if (paywall !== null) return paywall;
  }
  return {
    body: `Fixture summary for ${story.title}.`,
    mirrors: [],
    tweetPreview: null,
  };
}
