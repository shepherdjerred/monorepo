import type {
  GitHubClient,
  GitHubReleaseNote,
} from "@shepherdjerred/ops-clients/github.ts";
import type { RenovateLink } from "@shepherdjerred/ops-model/facets.ts";
import type { UpstreamRepoIdentity } from "./registry-resolver.ts";
import { normalizeVersionString, sanitizeHttpsUrl } from "./semver-utils.ts";
import { effectiveReleaseVersion } from "./tag-matching.ts";

const MAX_CHANGELOG_BYTES = 512 * 1024;
const MAX_LINKED_CHANGELOGS = 4;
const POINTER_CAPTION =
  /^(?:full |(?:please )?(?:see|view|read|refer to) (?:the )?)?(?:change ?log|release notes|comparison)(?: for release notes| available at)?$/iu;

/** Identify release bodies that consist only of a link to the actual notes. */
function releaseNoteReference(body: string): string | undefined {
  const line = body.trim();
  if (line.length > 2048) return undefined;
  const link = /^(.*?)(https?:\/\/[^\s<>()]+)>?\)?$/iu.exec(line);
  if (link?.[2] === undefined) return undefined;
  const caption = (link[1] ?? "")
    .replace(/\]\($/u, "")
    .replaceAll(/[[<*:]/gu, "")
    .trim();
  return caption === "" || POINTER_CAPTION.test(caption) ? link[2] : undefined;
}

type LinkedChangelog = {
  readonly path: string;
  readonly ref: string;
  readonly href: string;
  readonly anchor: string;
  readonly version: string;
};

export function buildReleaseEvidenceLinks(
  releases: readonly GitHubReleaseNote[],
  changelogs: ReadonlyMap<string, { readonly href: string }>,
  repo: UpstreamRepoIdentity,
  targetVersion: string,
): RenovateLink[] {
  const newestNotes = releases.toReversed();
  const links: RenovateLink[] = newestNotes.flatMap((release) => {
    const source = changelogs.get(release.tagName);
    return source === undefined
      ? []
      : [
          {
            kind: "changelog",
            label: `${release.tagName} changelog`,
            url: source.href,
          },
        ];
  });
  const inlineNotes = newestNotes.filter(
    (release) => !changelogs.has(release.tagName),
  );
  links.push(
    ...inlineNotes.slice(0, 2).flatMap((release): RenovateLink[] => {
      const safe = sanitizeHttpsUrl(release.url);
      if (safe === undefined) return [];
      const version = effectiveReleaseVersion(release, targetVersion);
      const label =
        version === release.tagName
          ? `${release.tagName} release`
          : `${release.tagName} (${version}) release`;
      return [{ kind: "release", label, url: safe }];
    }),
  );
  if (releases.length > 2) {
    links.push({
      kind: "changelog",
      label: `All ${repo.name} releases`,
      url: `https://github.com/${repo.owner}/${repo.name}/releases`,
    });
  }
  return links;
}

function githubMarkdownPath(
  pathname: string,
  repo: UpstreamRepoIdentity,
): string | undefined {
  const [, owner, name, kind, ref = "", ...rest] = pathname.split("/");
  const segments =
    ref === "refs" && ["heads", "tags"].includes(rest[0] ?? "")
      ? rest.slice(2)
      : rest;
  if (
    kind !== "blob" ||
    ref === "" ||
    owner?.toLowerCase() !== repo.owner.toLowerCase() ||
    name?.toLowerCase() !== repo.name.toLowerCase() ||
    segments.some((segment) => !/^[\w.-]+$/u.test(segment)) ||
    !/\.md$/iu.test(segments.at(-1) ?? "")
  ) {
    return undefined;
  }
  return segments.join("/");
}

/** Pin a same-repository changelog link to the exact release tag for the evidence. */
function pinnedChangelog(
  reference: string,
  repo: UpstreamRepoIdentity,
  tag: string,
  releaseVersion: string,
): LinkedChangelog | undefined {
  const link = URL.parse(reference);
  if (
    link?.origin !== "https://github.com" ||
    link.username !== "" ||
    link.password !== "" ||
    link.hash === "" ||
    !/^[\w@-][\w@.+-]*$/u.test(tag)
  ) {
    return undefined;
  }
  const path = githubMarkdownPath(link.pathname, repo);
  const version = normalizeVersionString(releaseVersion.split("@").at(-1));
  if (path === undefined || version === null) return undefined;
  const slug = `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  return {
    path,
    ref: `refs/tags/${tag}`,
    href: `https://github.com/${slug}/blob/refs/tags/${encodeURIComponent(tag)}/${path}${link.hash}`,
    anchor: link.hash.slice(1),
    version,
  };
}

function markdownHeadings(lines: readonly string[]) {
  const headings: { offset: number; depth: number; title: string }[] = [];
  let fence: string | undefined;
  for (const [offset, line] of lines.entries()) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
    const marker = fenceMatch?.[1];
    if (fence !== undefined) {
      if (
        fenceMatch?.[1]?.startsWith(fence) === true &&
        line.slice(fenceMatch[0].length).trim() === ""
      ) {
        fence = undefined;
      }
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      continue;
    }
    const heading = /^ {0,3}(#{1,6})[\t ]+(\S.*)$/u.exec(line);
    if (heading?.[1] !== undefined && heading[2] !== undefined) {
      headings.push({ offset, depth: heading[1].length, title: heading[2] });
    }
  }
  return headings;
}

function matchesReleaseHeading(
  title: string,
  source: LinkedChangelog,
): boolean {
  const lower = title.toLowerCase().replace(/[\t ]+#+[\t ]*$/u, "");
  const anchor = lower
    .replaceAll(/[^\w -]/gu, "")
    .trimEnd()
    .replaceAll(" ", "-");
  const version =
    /^\[?(v?\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?(?:\+[\w.-]+)?)\]?(?=$|\s)/u.exec(
      lower,
    )?.[1];
  return (
    anchor === source.anchor &&
    normalizeVersionString(version) === source.version.toLowerCase()
  );
}

async function fetchLinkedReleaseNotes(
  github: Pick<GitHubClient, "rawRepoFile">,
  repo: UpstreamRepoIdentity,
  source: LinkedChangelog,
): Promise<string | undefined> {
  let markdown: string | undefined;
  try {
    markdown = await github.rawRepoFile({
      ...repo,
      path: source.path,
      ref: source.ref,
      maxBytes: MAX_CHANGELOG_BYTES,
    });
  } catch {
    // The release tag may not contain the file. The compare API is next.
    return undefined;
  }
  if (markdown === undefined) return undefined;
  const lines = markdown.split(/\r?\n/u);
  const headings = markdownHeadings(lines);
  const index = headings.findIndex(({ title }) =>
    matchesReleaseHeading(title, source),
  );
  const heading = headings[index];
  if (heading === undefined) return undefined;
  const end = headings
    .slice(index + 1)
    .find(({ depth }) => depth <= heading.depth);
  const section = lines
    .slice(heading.offset + 1, end?.offset)
    .join("\n")
    .trim();
  return section === "" ? undefined : section;
}

export async function resolveReleaseBodies(
  releases: readonly GitHubReleaseNote[],
  github: Partial<Pick<GitHubClient, "rawRepoFile">>,
  repo: UpstreamRepoIdentity,
  targetVersion: string,
) {
  const notes = releases.map((release) => ({
    release,
    reference: releaseNoteReference(release.body),
  }));
  const changelogs = new Map<string, { body: string; href: string }>();
  if (github.rawRepoFile !== undefined) {
    const client = { rawRepoFile: github.rawRepoFile.bind(github) };
    const linked = notes.flatMap(({ release, reference }) => {
      const source =
        reference === undefined
          ? undefined
          : pinnedChangelog(
              reference,
              repo,
              release.tagName,
              effectiveReleaseVersion(release, targetVersion),
            );
      return source === undefined ? [] : [{ release, source }];
    });
    for (const { release, source } of linked.slice(-MAX_LINKED_CHANGELOGS)) {
      const body = await fetchLinkedReleaseNotes(client, repo, source);
      if (body !== undefined) {
        changelogs.set(release.tagName, { body, href: source.href });
      }
    }
  }
  return {
    changelogs,
    withNotes: notes.flatMap(({ release, reference }) => {
      if (reference === undefined && release.body.trim() !== "")
        return [release];
      const linked = changelogs.get(release.tagName);
      return linked === undefined ? [] : [{ ...release, body: linked.body }];
    }),
    unresolvedReferences: notes.flatMap(({ release, reference }) =>
      reference === undefined || changelogs.has(release.tagName)
        ? []
        : [release.body],
    ),
  };
}
