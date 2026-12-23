import type { RichTextBlock } from "@shepherdjerred/orange/shared/types.ts";
import type {
  UpstreamComment,
  UpstreamSearchHit,
  UpstreamStory,
} from "./types.ts";

export type MutableComment = {
  readonly id: number;
  readonly parentId: number;
  readonly storyId: number;
  by: string | null;
  readonly time: number;
  blocks: RichTextBlock[];
  rawText: string;
  deleted: boolean;
  readonly dead: boolean;
  readonly children: MutableComment[];
};

export type MutableStory = {
  readonly base: Omit<UpstreamStory, "descendants">;
  descendants: number;
  readonly rawText: string;
  readonly comments: MutableComment[];
};

export type SeedUser = readonly [string, number, number, string];

export type StorySeed = readonly [
  number,
  string,
  string | null,
  string,
  number,
  0 | 1 | 2,
  number,
  ("story" | "job" | "poll")?,
  string?,
];

export type CommentSeed = readonly [
  number,
  number,
  number,
  string,
  number,
  string,
];

export const SEED_USERS: readonly SeedUser[] = [
  [
    "pg",
    157_264,
    1_160_418_092,
    '<p>Essays at <a href="https://paulgraham.com">paulgraham.com</a>.</p>',
  ],
  [
    "dang",
    21_480,
    1_313_162_500,
    "<p>Hacker News moderator. Email hn@ycombinator.com for moderation questions.</p>",
  ],
  [
    "tptacek",
    214_920,
    1_201_295_340,
    "<p>Security engineering, distributed systems, and Fly.io.</p>",
  ],
  [
    "patio11",
    132_410,
    1_204_820_100,
    "<p>Writing about software, finance, and internet infrastructure.</p>",
  ],
  [
    "kelseyhightower",
    42_190,
    1_362_412_800,
    "<p>Minimalist infrastructure and systems reliability.</p>",
  ],
  ["drh", 38_750, 1_285_112_000, "<p>Architect of SQLite and Fossil SCM.</p>"],
  [
    "danluu",
    67_320,
    1_321_900_400,
    "<p>Hardware, performance measurement, and postmortems.</p>",
  ],
];

export const STORY_SEEDS: readonly StorySeed[] = [
  [
    40_001_001,
    "Rust 1.92: Faster incremental builds and clearer borrow diagnostics",
    "https://github.com/rust-lang/rust",
    "tptacek",
    412,
    0,
    0,
  ],
  [
    40_001_002,
    "How Cloudflare routes 70M HTTP requests per second with eBPF",
    "https://blog.cloudflare.com/ebpf-packet-routing",
    "kelseyhightower",
    328,
    0,
    1,
  ],
  [
    40_001_003,
    "SQLite WAL2: Concurrent writers without lock contention",
    "https://sqlite.org/wal2.html",
    "drh",
    289,
    0,
    2,
  ],
  [
    40_001_004,
    "Ask HN: What small internal tool saved your team the most time this year?",
    null,
    "patio11",
    245,
    0,
    3,
    "story",
    "<p>We replaced three brittle shell scripts with a single 400-line typed CLI and cut onboarding friction in half.</p><p>What <i>unremarkable</i> internal tool quietly paid off most for your team?</p>",
  ],
  [
    40_001_005,
    "Show HN: Minimal keyboard-first Hacker News reader with local notes",
    "https://github.com/shepherdjerred/orange",
    "dang",
    198,
    0,
    4,
    "story",
    "<p>Built a fast reading-focused interface with chronological front-page filtering, inline author notes, and strict rich-text parsing.</p>",
  ],
  [
    40_001_006,
    "Scaling Sparse Mixture-of-Experts with Predictable Tail Latency",
    "https://arxiv.org/abs/2604.01420",
    "pg",
    176,
    0,
    5,
  ],
  [
    40_001_007,
    "Oxide Computer (YC) is hiring firmware and distributed systems engineers",
    "https://oxide.computer/careers",
    "oxidejobs",
    1,
    0,
    6,
    "job",
  ],
  [
    40_001_008,
    "Why PostgreSQL vacuum still surprises senior engineers",
    "https://postgres.fm/blog/vacuum-internals",
    "patio11",
    354,
    1,
    0,
  ],
  [
    40_001_009,
    "Show HN: Local-first CRDT spreadsheet engine in WebAssembly",
    "https://github.com/sqlite/wasm-sheets",
    "drh",
    214,
    1,
    1,
  ],
  [
    40_001_010,
    "Ask HN: How do you structure observability for a 3-person SaaS?",
    null,
    "kelseyhightower",
    163,
    1,
    2,
    "story",
    "<p>Looking for practical setups that avoid spending more on telemetry than on application compute.</p>",
  ],
  [
    40_001_011,
    "A visual guide to CPU branch prediction and speculative execution",
    "https://danluu.com/branch-prediction-visual",
    "danluu",
    487,
    1,
    3,
  ],
  [
    40_001_012,
    "Designing zero-downtime schema migrations for multi-terabyte tables",
    "https://blog.cloudflare.com/zero-downtime-migrations",
    "kelseyhightower",
    271,
    1,
    4,
  ],
  [
    40_001_013,
    "The quiet resilience of plain-text protocols",
    "https://rachelbythebay.com/w/2026/plain-text/",
    "pg",
    392,
    2,
    0,
  ],
  [
    40_001_014,
    "Show HN: Terminal flamegraph profiler for Bun and Node",
    "https://github.com/oven-sh/bun-flame",
    "tptacek",
    184,
    2,
    1,
  ],
  [
    40_001_015,
    "Linear (YC S19) is hiring staff infrastructure engineers",
    "https://linear.app/careers",
    "linearjobs",
    1,
    2,
    2,
    "job",
  ],
];

export const COMMENT_SEEDS: readonly CommentSeed[] = [
  [
    40_002_001,
    40_001_001,
    40_001_001,
    "pg",
    120,
    '<p>Incremental compile latency is one of those <i>second-order</i> multipliers: shaving 4 seconds off every test loop changes how aggressively people refactor.</p><p>The diagnostic notes in <a href="https://github.com/rust-lang/rust">the release PR</a> are remarkably readable too.</p>',
  ],
  [
    40_002_002,
    40_002_001,
    40_001_001,
    "tptacek",
    240,
    "<p>Agreed (OP here). On our 280-crate workspace, switching the incremental query fingerprint cut edit-check cycles from 3.8s to 1.4s:</p><pre><code>CARGO_INCREMENTAL=1 cargo check --workspace\n# before: 3.82s wall\n# after:  1.41s wall</code></pre>",
  ],
  [
    40_002_003,
    40_002_002,
    40_001_001,
    "patio11",
    360,
    "<p>That matches what we see in billing backends: once feedback drops below two seconds, engineers stop batching unrelated edits into giant PRs.</p>",
  ],
  [
    40_002_004,
    40_002_003,
    40_001_001,
    "kelseyhightower",
    480,
    "<p>Smaller PRs also make rollbacks boring again. Keep CI under three minutes and <i>almost every</i> operational fire gets easier to extinguish.</p>",
  ],
  [
    40_002_005,
    40_002_004,
    40_001_001,
    "tptacek",
    600,
    "<p>Exactly — pairing fast local checks with deterministic integration fixtures eliminated 90% of our &quot;works on my laptop&quot; CI retries.</p>",
  ],
  [
    40_002_006,
    40_002_005,
    40_001_001,
    "danluu",
    720,
    "<p>Worth noting that filesystem stat overhead on macOS still dominates cold caches; disabling Spotlight indexing on <code>target/</code> gave us another 18%.</p>",
  ],
  [
    40_002_007,
    40_001_001,
    40_001_001,
    "dang",
    900,
    '<p>Related discussion from last month on compiler diagnostics: <a href="https://news.ycombinator.com/item?id=40001003">SQLite WAL2 thread</a>.</p>',
  ],
  [
    40_002_008,
    40_002_007,
    40_001_001,
    "drh",
    1020,
    "<p>Good diagnostics are essentially documentation delivered at the exact moment the programmer cares most.</p>",
  ],
  [
    40_002_009,
    40_001_004,
    40_001_004,
    "kelseyhightower",
    300,
    "<p>A single-binary migration dry-runner that clones schema metadata and prints lock acquisition times before deploy.</p>",
  ],
  [
    40_002_010,
    40_001_005,
    40_001_005,
    "patio11",
    400,
    "<p>Keyboard navigation plus per-author notes is the combination I have wanted for ten years.</p>",
  ],
];

const SECONDS_PER_DAY = 86_400;

export function computeSeedTimestamp(
  nowSec: number,
  todayStartSec: number,
  dayOffset: 0 | 1 | 2,
  slotIndex: number,
): number {
  if (dayOffset === 0) {
    const elapsedToday = nowSec - todayStartSec;
    if (elapsedToday <= 120) {
      return Math.max(todayStartSec, nowSec - (slotIndex + 1) * 10);
    }
    const step = Math.min(3600, Math.floor((elapsedToday - 60) / 8));
    return Math.max(todayStartSec, nowSec - 60 - (slotIndex + 1) * step);
  }
  return (
    todayStartSec - dayOffset * SECONDS_PER_DAY + (18 - slotIndex * 2) * 3600
  );
}

export function toUpstreamComment(c: MutableComment): UpstreamComment {
  return {
    id: c.id,
    parentId: c.parentId,
    by: c.by,
    time: c.time,
    blocks: c.blocks,
    deleted: c.deleted,
    dead: c.dead,
    children: c.children.map((child) => toUpstreamComment(child)),
  };
}

export function toUpstreamStory(s: MutableStory): UpstreamStory {
  return { ...s.base, descendants: s.descendants };
}

export function storyToSearchHit(s: MutableStory): UpstreamSearchHit {
  return {
    id: s.base.id,
    kind: "story",
    title: s.base.title,
    storyId: s.base.id,
    storyTitle: s.base.title,
    url: s.base.url,
    domain: s.base.domain,
    by: s.base.by,
    points: s.base.score,
    numComments: s.descendants,
    time: s.base.time,
    commentBlocks: [],
  };
}

export function commentToSearchHit(
  c: MutableComment,
  storiesById: ReadonlyMap<number, MutableStory>,
): UpstreamSearchHit {
  return {
    id: c.id,
    kind: "comment",
    title: null,
    storyId: c.storyId,
    storyTitle: storiesById.get(c.storyId)?.base.title ?? null,
    url: null,
    domain: null,
    by: c.by ?? "[deleted]",
    points: null,
    numComments: null,
    time: c.time,
    commentBlocks: c.blocks,
  };
}
