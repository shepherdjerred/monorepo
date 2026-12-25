import { z } from "zod";
import {
  APP_HOSTS,
  githubPullRequestLink,
} from "@shepherdjerred/ops-model/tool-links.ts";

/**
 * Typed references between the first-party consoles: `AI-123`, `FM-12`,
 * `INC-4`, `PR #6923`. One list of kinds, one canonical id per reference, a
 * finder for plain text, and the page each reference opens.
 *
 * Adding a kind is one entry here and one page below, made when its page
 * exists: `EXP-` and `ERR-` are left for Experiments and Errors, which number
 * nothing yet. `alias` is the kind's name in links Agents already stores (and,
 * for `pr`, Incidents).
 */
const DEFINITIONS = [
  { kind: "tracker-issue", prefixes: ["AI", "SJ"], alias: "tracker_issue" },
  { kind: "forum-thread", prefixes: ["FM"], alias: "forum_post" },
  { kind: "incident", prefixes: ["INC"], alias: "incident" },
  { kind: "merge-batch", prefixes: ["MB"], alias: "merge-batch" },
  { kind: "merge-train", prefixes: ["MT"], alias: "merge-train" },
  { kind: "security-finding", prefixes: ["SEC"], alias: "security-finding" },
  { kind: "pull-request", prefixes: ["PR"], alias: "pr" },
] as const;

export type EntityKind = (typeof DEFINITIONS)[number]["kind"];

export type EntityRef = {
  /** The one form to store or compare: `AI-123`, `shepherdjerred/monorepo#6923`. */
  readonly id: string;
  readonly number: number;
} & (
  | { readonly kind: Exclude<EntityKind, "pull-request"> }
  | {
      readonly kind: "pull-request";
      /** `owner/name`, in lower case. */
      readonly repo: string;
    }
);

/** Every known prefix, in upper case, with the kind it names. */
export const ENTITY_PREFIXES: ReadonlyMap<string, EntityKind> = new Map(
  DEFINITIONS.flatMap(({ kind, prefixes }) =>
    prefixes.map((prefix) => [prefix, kind] as const),
  ),
);

const MONOREPO = "shepherdjerred/monorepo";

function pullRequest(repo: string, digits: string): EntityRef | null {
  const number = Number(digits);
  const name = repo.toLowerCase();
  return Number.isSafeInteger(number) && number > 0
    ? {
        kind: "pull-request",
        id: `${name}#${String(number)}`,
        number,
        repo: name,
      }
    : null;
}

function prefixed(prefix: string, digits: string): EntityRef | null {
  const upper = prefix.toUpperCase();
  const kind = ENTITY_PREFIXES.get(upper);
  if (kind === undefined) return null;
  return kind === "pull-request"
    ? pullRequest(MONOREPO, digits)
    : { kind, id: `${upper}-${digits}`, number: Number(digits) };
}

// Fifteen digits always fit a safe integer, and bound every match below.
const NUMBER = String.raw`[1-9]\d{0,14}`;
const REPO = String.raw`[\w.-]+/[\w.-]+`;

const TYPED = new RegExp(
  String.raw`^(?:(?<prefix>${[...ENTITY_PREFIXES.keys()].join("|")})-|PR\s?#|(?<repo>${REPO})#)(?<digits>${NUMBER})$`,
  "iu",
);
// What a link's kind lets it leave out. `normalizePullRequestRef` in
// agent-identity reads these too; a test in toolkit compares the two.
const LINKED_PULL_REQUESTS = [
  new RegExp(String.raw`^(?:PR#?|#|(?<repo>${REPO})#)?(?<digits>\d+)$`, "iu"),
  new RegExp(
    String.raw`^https?://github\.com/(?<repo>${REPO})/pull/(?<digits>\d+)(?:[/?#].*)?$`,
    "iu",
  ),
];
const BARE_NUMBER = new RegExp(`^#?(?<digits>${NUMBER})$`, "u");

/**
 * Reads one whole reference in any accepted spelling, in either case:
 * `ai-123`, `PR-6923`, `PR#6923`, `PR #6923`, `shepherdjerred/monorepo#6923`.
 * A bare number has no kind, so it is not a reference.
 */
export function parseEntityRef(value: string): EntityRef | null {
  const groups = TYPED.exec(value.trim())?.groups;
  const digits = groups?.["digits"];
  if (digits === undefined) return null;
  const repo = groups?.["repo"];
  return repo === undefined
    ? prefixed(groups?.["prefix"] ?? "PR", digits)
    : pullRequest(repo, digits);
}

/**
 * Reads a stored `{ kind, ref }` link. The kind may be a name another service
 * uses, and says what a bare `6923` or `#6923` means.
 */
export function parseEntityLink(kind: string, ref: string): EntityRef | null {
  const definition = DEFINITIONS.find(
    (known) => known.kind === kind || known.alias === kind,
  );
  if (definition === undefined) return null;
  const value = ref.trim();
  const typed = parseEntityRef(value);
  if (typed !== null) return typed.kind === definition.kind ? typed : null;
  if (definition.kind === "pull-request") {
    for (const spelling of LINKED_PULL_REQUESTS) {
      const groups = spelling.exec(value)?.groups;
      const digits = groups?.["digits"];
      if (digits !== undefined)
        return pullRequest(groups?.["repo"] ?? MONOREPO, digits);
    }
    return null;
  }
  const digits = BARE_NUMBER.exec(value)?.groups?.["digits"];
  // Two teams share a kind, so there a bare number names no issue.
  return digits === undefined || definition.prefixes.length > 1
    ? null
    : prefixed(definition.prefixes[0], digits);
}

/**
 * The spellings of a reference, canonical id first. `parseEntityRef` reads
 * every `typed` one. The `linked` ones mean it only beside its kind, as in a
 * stored link, and `parseEntityLink` reads both. Case never matters.
 */
export function entityRefSpellings(ref: EntityRef): {
  readonly typed: readonly string[];
  readonly linked: readonly string[];
} {
  const number = String(ref.number);
  const bare = [`#${number}`, number];
  if (ref.kind !== "pull-request") {
    return {
      typed: [ref.id],
      linked: ref.kind === "tracker-issue" ? [] : bare,
    };
  }
  const { url } = entityRefPage(ref);
  return ref.repo === MONOREPO
    ? {
        typed: [ref.id, `PR #${number}`, `PR#${number}`, `PR-${number}`],
        linked: [url, `PR${number}`, ...bare],
      }
    : { typed: [ref.id], linked: [url] };
}

export type EntityRefMatch = {
  readonly ref: EntityRef;
  readonly start: number;
  readonly end: number;
};

type FindOptions = {
  /**
   * Text that comes just before, when the caller holds it apart. It is only
   * read to tell whose pull request `PR #12` is.
   */
  readonly before?: string;
  /** Also read the addresses of our own pull requests, issues and threads. */
  readonly urls?: boolean;
};

// In running text a pull request is written with `#`; `PR-12` is not used.
const TEXT_PREFIXES = [...ENTITY_PREFIXES.keys()]
  .filter((prefix) => prefix !== "PR")
  .join("|");
const ONE_REF = String.raw`(?:(?:${TEXT_PREFIXES})-|PR\s?#|${MONOREPO}#)${NUMBER}`;
// Not inside a longer word, version, path, address or URL fragment.
const LEFT_EDGE = String.raw`(?<![\p{L}\p{N}_@%=./\\-]|\S#)`;
const RIGHT_EDGE = String.raw`(?![\p{L}\p{N}_@%]|[-.+][\p{L}\p{N}_]|[/\\][\p{L}\p{N}_.#])`;
// People write `AI-1/AI-2`, `INC-171/172` and `AI-1629/#6618`. Such a run is
// matched whole, so that any other slash still marks a path. Its length is
// capped to keep the work per position constant.
const RUN = String.raw`(?<run>${ONE_REF}(?:/(?:${ONE_REF}|#?${NUMBER})){0,30})`;
const ANY_URL = String.raw`://\S+|\bwww\.\S+`;
const OWN_URL = [
  String.raw`https://github\.com/${MONOREPO}/pull/(?<pull>${NUMBER})`,
  String.raw`${APP_HOSTS.tracker.replaceAll(".", String.raw`\.`)}/(?:issues|forum)/(?<page>(?:AI|SJ|FM)-${NUMBER})`,
]
  .map((url) => String.raw`${url}(?![\p{L}\p{N}_-])(?:[/?#]\S*)?`)
  .join("|");
// URLs come first, so the scan consumes them before looking inside.
const TEXT = new RegExp(`${ANY_URL}|${LEFT_EDGE}${RUN}${RIGHT_EDGE}`, "gu");
const TEXT_AND_URLS = new RegExp(`${OWN_URL}|${TEXT.source}`, "gu");
const IN_RUN = new RegExp(ONE_REF, "gu");

// Capped, because it is read again for every pull request in the text. A word
// the cap may have cut short counts as another repository.
const BEFORE_LENGTH = 200;
const OUR_PATHS =
  /^["'([]*(?:(?:https:\/\/)?(?:github\.com\/)?shepherdjerred\/monorepo(?:\/.*)?|origin\/.*|CI\/CD)$/u;

/**
 * Whether the word before `PR #12` may name another repository. Any word with
 * a slash may, bar a few that are common here: a missed link costs less than
 * one to the wrong pull request.
 */
function followsAnotherRepo(before: string): boolean {
  if (!/\s$/u.test(before)) return false;
  const words = before.trim().split(/\s+/u);
  // A lone slash only separates: `AI-1 / PR #12`.
  const word = words.at(words.at(-1) === "/" ? -2 : -1) ?? "";
  return (
    (word.includes("/") || word.length > BEFORE_LENGTH / 2) &&
    // The next sentence or clause is about something else.
    !/[.,]$/u.test(word) &&
    !OUR_PATHS.test(word)
  );
}

/** The reference in one of our own addresses, up to the end of its id. */
function inOwnUrl(match: RegExpExecArray): EntityRefMatch[] {
  const pull = match.groups?.["pull"];
  const id = pull ?? match.groups?.["page"];
  if (id === undefined) return [];
  const ref = parseEntityRef(pull === undefined ? id : `${MONOREPO}#${id}`);
  // Neither address holds the reference's text any earlier.
  const end = match.index + match[0].indexOf(id) + id.length;
  return ref === null ? [] : [{ ref, start: match.index, end }];
}

/** The references in one run; `before` is the text up to it. */
function inRun(run: string, offset: number, before: string): EntityRefMatch[] {
  const foreign = run.startsWith("PR") && followsAnotherRepo(before);
  return [...run.matchAll(IN_RUN)].flatMap(({ 0: spelling, index }) => {
    const ref = parseEntityRef(spelling);
    const start = offset + index;
    return ref === null || (foreign && spelling.startsWith("PR"))
      ? []
      : [{ ref, start, end: start + spelling.length }];
  });
}

/**
 * Finds the references in plain text, in order and without overlaps. Takes
 * time linear in the length of the text, which may be untrusted.
 *
 * Only upper-case known prefixes count, so `UTF-8` and `SHA-256` do not. A
 * bare `#123` does not either: it may be an issue, a pipeline or a list item.
 */
export function findEntityRefs(
  text: string,
  { before = "", urls = false }: FindOptions = {},
): EntityRefMatch[] {
  return [...text.matchAll(urls ? TEXT_AND_URLS : TEXT)].flatMap((match) => {
    const run = match.groups?.["run"];
    if (run === undefined) return inOwnUrl(match);
    const near = text.slice(
      Math.max(0, match.index - BEFORE_LENGTH),
      match.index,
    );
    return inRun(run, match.index, (before + near).slice(-BEFORE_LENGTH));
  });
}

export type EntityPage = {
  /** The first-party app that serves the page, or null when it is outside. */
  readonly app: keyof typeof APP_HOSTS | null;
  /** Path and query on that app; empty when `app` is null. */
  readonly path: string;
  readonly url: string;
  /**
   * Whether the page shows this one item. When false it is the nearest page
   * there is: fit for someone who asked for it, misleading as a link in prose.
   */
  readonly showsItem: boolean;
};

function appPage(
  app: keyof typeof APP_HOSTS,
  path: string,
  showsItem = true,
): EntityPage {
  return { app, path, url: `${APP_HOSTS[app]}${path}`, showsItem };
}

/** The page that shows a reference. */
export function entityRefPage(ref: EntityRef): EntityPage {
  switch (ref.kind) {
    case "tracker-issue":
      return appPage("tracker", `/issues/${ref.id}`);
    case "forum-thread":
      return appPage("tracker", `/forum/${ref.id}`);
    case "incident":
      return appPage("hub", `/incidents/${ref.id}`);
    // Merge cannot open one batch or train yet.
    case "merge-batch":
    case "merge-train":
      return appPage("hub", "/merge", false);
    // A finding's own page needs its project; the search needs only the id.
    // `focus=0` keeps closed and minor findings in the results.
    case "security-finding":
      return appPage("hub", `/security/findings?q=${ref.id}&focus=0`);
    case "pull-request":
      return {
        app: null,
        path: "",
        url:
          ref.repo === MONOREPO
            ? githubPullRequestLink(ref.number).url
            : `https://github.com/${ref.repo}/pull/${String(ref.number)}`,
        showsItem: true,
      };
  }
}

/**
 * References in Markdown, over a syntax tree the caller has parsed (mdast, as
 * remark makes). This package needs no Markdown parser of its own.
 */
export type MarkdownNode = {
  type: string;
  value?: string | undefined;
  url?: string | undefined;
  children?: MarkdownNode[] | undefined;
  [key: string]: unknown;
};
const NodeSchema: z.ZodType<MarkdownNode> = z.lazy(() =>
  z.looseObject({
    type: z.string(),
    value: z.string().optional(),
    url: z.string().optional(),
    children: z.array(NodeSchema).optional(),
  }),
);

const SKIPPED = new Set(["link", "linkReference", "code", "inlineCode"]);
// Their children are blocks, which do not continue each other's sentences.
const CONTAINERS = new Set([
  "root",
  "blockquote",
  "list",
  "listItem",
  "table",
  "tableRow",
  "footnoteDefinition",
]);

/** What a node reads as to the text after it. */
function plainText(node: MarkdownNode): string {
  if (node.type === "break") return "\n";
  if (node.type === "html") return "";
  const url = node.type === "link" ? (node.url ?? "") : "";
  if (url.startsWith("https://github.com/")) return url;
  return (
    node.value ??
    (node.children ?? []).map((child) => plainText(child)).join("")
  );
}

type Visit = {
  readonly text: (
    value: string,
    matches: readonly EntityRefMatch[],
  ) => MarkdownNode[];
  readonly link?: (url: string) => void;
};

/** Visits prose in order; returns the new node and the text up to its end. */
function walk(
  node: MarkdownNode,
  before: string,
  visit: Visit,
): { nodes: MarkdownNode[]; after: string } {
  if (node.type === "text" && node.value !== undefined) {
    return {
      nodes: visit.text(node.value, findEntityRefs(node.value, { before })),
      after: (before + node.value).slice(-200),
    };
  }
  if (node.type === "link" && node.url !== undefined) visit.link?.(node.url);
  if (node.children === undefined || SKIPPED.has(node.type)) {
    return {
      nodes: [node],
      after: (before + plainText(node)).slice(-200),
    };
  }
  let after = before;
  const children = node.children.flatMap((child) => {
    const walked = walk(child, CONTAINERS.has(node.type) ? "" : after, visit);
    after = walked.after;
    return walked.nodes;
  });
  return { nodes: [{ ...node, children }], after };
}

/**
 * Rewrites the prose of a Markdown tree. `replace` gets each text node outside
 * code and links, with the references found in it, and returns what to put
 * there.
 */
export function replaceMarkdownText(
  tree: unknown,
  replace: Visit["text"],
): MarkdownNode {
  const root = NodeSchema.parse(tree);
  return walk(root, "", { text: replace }).nodes[0] ?? root;
}

/**
 * The references a Markdown tree makes, in order: in its prose, and with
 * `urls` also through links to our own pull requests, issues and threads.
 */
export function findMarkdownEntityRefs(
  tree: unknown,
  { urls = false }: { readonly urls?: boolean } = {},
): EntityRef[] {
  const refs: EntityRef[] = [];
  walk(NodeSchema.parse(tree), "", {
    text: (value, matches) => {
      refs.push(...matches.map(({ ref }) => ref));
      return [{ type: "text", value }];
    },
    link: (url) => {
      if (!urls || !url.startsWith("https://")) return;
      const [match] = findEntityRefs(url, { urls });
      // Only the address itself counts, not text after a space in it.
      if (match?.start === 0) refs.push(match.ref);
    },
  });
  return refs;
}
