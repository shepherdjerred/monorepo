import {
  APP_HOSTS,
  githubPullRequestLink,
} from "@shepherdjerred/ops-model/tool-links.ts";

/**
 * Typed references between the first-party consoles: `AI-123`, `FM-12`,
 * `INC-4`, `PR #6923`. One list of kinds, one canonical id per reference, a
 * finder for plain text, and the page each reference opens.
 *
 * Adding a kind is one entry here, made when its page exists: `EXP-` and
 * `ERR-` are left for Experiments and Errors, which number nothing yet.
 */
export type EntityKind =
  | "tracker-issue"
  | "forum-thread"
  | "incident"
  | "merge-batch"
  | "merge-train"
  | "security-finding"
  | "pull-request";

export type EntityRef = {
  readonly kind: EntityKind;
  /** The one form to store or compare: `AI-123`, `shepherdjerred/monorepo#6923`. */
  readonly id: string;
};

export type EntityRefMatch = {
  readonly ref: EntityRef;
  readonly start: number;
  readonly end: number;
};

type EntityPage = {
  /** The first-party app that serves the page, or null when it is outside. */
  readonly app: "hub" | "tracker" | null;
  /** Path and query on that app; empty when `app` is null. */
  readonly path: string;
  readonly url: string;
};

const MONOREPO = "shepherdjerred/monorepo";

const PREFIX_KINDS: ReadonlyMap<string, EntityKind> = new Map([
  ["AI", "tracker-issue"],
  ["SJ", "tracker-issue"],
  ["FM", "forum-thread"],
  ["INC", "incident"],
  ["MB", "merge-batch"],
  ["MT", "merge-train"],
  ["SEC", "security-finding"],
  ["PR", "pull-request"],
]);

/** Kinds whose stored links may hold the bare number: they have one prefix. */
const NUMBERED_KINDS: ReadonlyMap<EntityKind, string> = new Map([
  ["forum-thread", "FM"],
  ["incident", "INC"],
  ["merge-batch", "MB"],
  ["merge-train", "MT"],
  ["security-finding", "SEC"],
  ["pull-request", "PR"],
]);

/** Kind names other services already store: Agents links, then Incidents links. */
const KIND_ALIASES: ReadonlyMap<string, EntityKind> = new Map([
  ["tracker_issue", "tracker-issue"],
  ["forum_post", "forum-thread"],
  ["pr", "pull-request"],
  ...[...new Set(PREFIX_KINDS.values())].map((kind) => [kind, kind] as const),
]);

function makeRef(prefix: string, digits: string): EntityRef | null {
  const upper = prefix.toUpperCase();
  const kind = PREFIX_KINDS.get(upper);
  if (kind === undefined) return null;
  return {
    kind,
    id:
      kind === "pull-request" ? `${MONOREPO}#${digits}` : `${upper}-${digits}`,
  };
}

// Fifteen digits always fit a safe integer, and bound every match below.
const NUMBER = String.raw`[1-9]\d{0,14}`;
const TYPED_PREFIXES = [...PREFIX_KINDS.keys()].join("|");
// In running text a pull request is written with `#`; `PR-12` is not used.
const TEXT_PREFIXES = [...PREFIX_KINDS.keys()]
  .filter((prefix) => prefix !== "PR")
  .join("|");
const PULL_REQUEST = String.raw`(?:PR\s?|${MONOREPO})#`;

const TYPED = new RegExp(
  `^(?:(?<prefix>${TYPED_PREFIXES})-|${PULL_REQUEST})(?<digits>${NUMBER})$`,
  "iu",
);
const PULL_REQUEST_URL = new RegExp(
  String.raw`^https://github\.com/${MONOREPO}/pull/(?<digits>${NUMBER})(?:[/?#].*)?$`,
  "iu",
);
const BARE_NUMBER = new RegExp(`^#?(?<digits>${NUMBER})$`, "u");

/**
 * Reads one whole reference in any accepted spelling, in either case:
 * `ai-123`, `PR-6923`, `PR#6923`, `PR #6923`, `shepherdjerred/monorepo#6923`.
 * A bare number has no kind, so it is not a reference.
 */
export function parseEntityRef(value: string): EntityRef | null {
  const groups = TYPED.exec(value.trim())?.groups;
  const digits = groups?.["digits"];
  return digits === undefined
    ? null
    : makeRef(groups?.["prefix"] ?? "PR", digits);
}

/**
 * Reads a stored `{ kind, ref }` link. The kind may be a name another service
 * uses, and says what a bare `6923` or `#6923` means.
 */
export function parseEntityLink(kind: string, ref: string): EntityRef | null {
  const canonicalKind = KIND_ALIASES.get(kind);
  if (canonicalKind === undefined) return null;
  const value = ref.trim();
  const typed = parseEntityRef(value);
  if (typed !== null) return typed.kind === canonicalKind ? typed : null;
  const prefix = NUMBERED_KINDS.get(canonicalKind);
  const digits =
    BARE_NUMBER.exec(value)?.groups?.["digits"] ??
    (canonicalKind === "pull-request"
      ? PULL_REQUEST_URL.exec(value)?.groups?.["digits"]
      : undefined);
  return prefix === undefined || digits === undefined
    ? null
    : makeRef(prefix, digits);
}

const ONE_REF = `(?:(?:${TEXT_PREFIXES})-|${PULL_REQUEST})${NUMBER}`;
// Not inside a longer word, version, path, address or URL fragment.
const LEFT_EDGE = String.raw`(?<![\p{L}\p{N}_@%=./\\-]|\S#)`;
const RIGHT_EDGE = String.raw`(?![\p{L}\p{N}_@%]|[-.+][\p{L}\p{N}_]|[/\\][\p{L}\p{N}_.#])`;
// `other/repo PR #12` names another repository's pull request.
const NOT_ANOTHER_REPO = String.raw`(?:(?!PR)|(?<!\w/[\w.-]{0,99}\w\s))`;
// People write `AI-1/AI-2`, `INC-171/172` and `AI-1629/#6618`. Such a run is
// matched whole, so that any other slash still marks a path. Its length is
// capped to keep the work per position constant.
const RUN = String.raw`${ONE_REF}(?:/(?:${ONE_REF}|#?${NUMBER})){0,30}`;
// URLs come first, so the scan consumes them before looking inside.
const TEXT = new RegExp(
  String.raw`://\S+|\bwww\.\S+|${LEFT_EDGE}${NOT_ANOTHER_REPO}(?<run>${RUN})${RIGHT_EDGE}`,
  "gu",
);
const IN_RUN = new RegExp(ONE_REF, "gu");

/**
 * Finds the references in plain text, in order and without overlaps. Takes
 * time linear in the length of the text, which may be untrusted.
 *
 * Only upper-case known prefixes count, so `UTF-8` and `SHA-256` do not. A
 * bare `#123` does not either: it may be an issue, a pipeline or a list item.
 */
export function findEntityRefs(text: string): EntityRefMatch[] {
  return [...text.matchAll(TEXT)].flatMap((match) =>
    [...(match.groups?.["run"] ?? "").matchAll(IN_RUN)].flatMap((found) => {
      const ref = parseEntityRef(found[0]);
      const start = match.index + found.index;
      return ref === null ? [] : [{ ref, start, end: start + found[0].length }];
    }),
  );
}

function appPage(app: "hub" | "tracker", path: string): EntityPage {
  return { app, path, url: `${APP_HOSTS[app]}${path}` };
}

/** The page that shows a reference. */
export function entityRefPage({ kind, id }: EntityRef): EntityPage {
  const segment = encodeURIComponent(id);
  switch (kind) {
    case "tracker-issue":
      return appPage("tracker", `/issues/${segment}`);
    case "forum-thread":
      return appPage("tracker", `/forum/${segment}`);
    case "incident":
      return appPage("hub", `/incidents/${segment}`);
    // Merge has one page and no link to a single batch or train yet.
    case "merge-batch":
    case "merge-train":
      return appPage("hub", "/merge");
    // A finding's own page needs its project; the search needs only the id.
    case "security-finding":
      return appPage("hub", `/security/findings?q=${segment}`);
    case "pull-request": {
      const number = Number(id.slice(id.indexOf("#") + 1));
      return { app: null, path: "", url: githubPullRequestLink(number).url };
    }
  }
}
