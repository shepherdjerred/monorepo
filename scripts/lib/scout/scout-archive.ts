import { readdir } from "node:fs/promises";
import path from "node:path";
import {
  RELEASE_ENTRYPOINTS,
  archiveEntrypoints,
} from "./scout-release-entrypoints.ts";

export const DELIVERY_SCOUT_RELEASE_WORK_DIR =
  ".delivery-artifacts/scout-release";

/** The tag `siteRelease` in `@scout-for-lol/data/build-identity.ts` reads. */
const SITE_RELEASE_META = "scout-site-release";

export async function hashSiteArchive(directory: string): Promise<string> {
  const paths: string[] = [];
  for await (const filePath of new Bun.Glob("**/*").scan({
    cwd: directory,
    onlyFiles: true,
  })) {
    paths.push(filePath);
  }
  paths.sort();
  const hasher = new Bun.CryptoHasher("sha256");
  for (const filePath of paths) {
    hasher.update(`${filePath}\0`);
    hasher.update(await Bun.file(`${directory}/${filePath}`).bytes());
  }
  return `sha256:${hasher.digest("hex")}`;
}

/** Both frontend flavors retain the current application/docs entrypoints. */
export async function assertScoutArchiveSource(
  directory: string,
  flavor: "prod" | "beta",
): Promise<void> {
  const present = await archiveEntrypoints(directory);
  for (const required of RELEASE_ENTRYPOINTS)
    if (!present.includes(required))
      throw new Error(`Scout ${flavor} archive is missing ${required}`);
}

async function siteFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => {
      if (!entry.isFile() && !entry.isDirectory())
        throw new Error(`Scout site has an unsupported entry: ${entry.name}`);
      return entry.isFile();
    })
    .map((entry) =>
      path
        .relative(directory, path.join(entry.parentPath, entry.name))
        .replaceAll("\\", "/"),
    )
    .sort();
}

/**
 * Name a finished, unstamped site by its own content: every file, including
 * dotfiles, by sorted path. Two builds of the same site share one identity, so
 * a backend-only change does not produce a new archive.
 */
async function siteContentIdentity(directory: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const file of await siteFiles(directory)) {
    const bytes = await Bun.file(path.join(directory, file)).bytes();
    // Lengths keep one file's bytes from reading as the next file's path.
    hasher.update(`${file}\0${bytes.byteLength.toString()}\0`);
    hasher.update(bytes);
  }
  return `scout-site@sha256:${hasher.digest("hex")}`;
}

/** Add the release tag to one page, or return undefined if it has no head. */
function stampPage(html: string, identity: string): string | undefined {
  if (html.includes(`name="${SITE_RELEASE_META}"`))
    throw new Error("Scout page already has a release tag");
  const head = /<head(?:\s[^>]*)?>/iu.exec(html);
  if (head === null) return undefined;
  const end = head.index + head[0].length;
  return `${html.slice(0, end)}<meta name="${SITE_RELEASE_META}" content="${identity}">${html.slice(end)}`;
}

/** Fail when the built app would not find the tag, for example after a rename. */
async function assertAppReadsTag(
  directory: string,
  files: readonly string[],
): Promise<void> {
  for (const file of files) {
    if (!file.startsWith("app/") || !file.endsWith(".js")) continue;
    const script = await Bun.file(path.join(directory, file)).text();
    if (script.includes(SITE_RELEASE_META)) return;
  }
  throw new Error(`The built Scout app never reads ${SITE_RELEASE_META}`);
}

/**
 * Write the site's identity into its pages. It goes in the HTML and never in
 * the JavaScript: script files are cached permanently by name, so one name
 * must never have two contents.
 */
export async function stampSiteRelease(directory: string): Promise<string> {
  const identity = await siteContentIdentity(directory);
  const files = await siteFiles(directory);
  await assertAppReadsTag(directory, files);
  for (const page of files.filter((file) => file.endsWith(".html"))) {
    const file = Bun.file(path.join(directory, page));
    const html = await file.text();
    const stamped = stampPage(html, identity);
    if (stamped !== undefined) await file.write(stamped);
    // Redirect stubs and site-verification files have no head and run no code.
    else if (/<script[\s>]/iu.test(html))
      throw new Error(`${page} runs scripts but has no head to stamp`);
  }
  return identity;
}
