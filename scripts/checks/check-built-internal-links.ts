import path from "node:path";

type SiteLinkConfig = {
  readonly basePath?: string;
  readonly externalExactPaths?: readonly string[];
  readonly externalPrefixes?: readonly string[];
  readonly stripWebringSummary?: boolean;
};

export const SITE_CONFIGS: Readonly<Record<string, SiteLinkConfig>> = {
  "sjer.red": { stripWebringSummary: true },
  "webring/example": {},
  "ts-mc-docs": {},
  "glitter-boys": {},
  "cooklang-rich-preview": {},
  "cross-compilers-site": {},
  "docs/wiki": {},
  "landing-pages": {},
  "stocks-sjer-red": {},
  // Scout mounts docs-site at /docs alongside frontend (/) and app (/app/).
  "scout-for-lol/docs-site": {
    basePath: "/docs",
    externalExactPaths: ["/", "/privacy", "/support", "/tos"],
    externalPrefixes: ["/app/", "/assets/scout/"],
  },
  // Scout mounts frontend at / alongside docs-site (/docs/) and app (/app/).
  "scout-for-lol/frontend": {
    externalPrefixes: ["/app/", "/docs/"],
  },
};

const ATTRIBUTE_PATTERN =
  /(?:href|src)=(['"])(\/[^'"#?\s>]*)(?:[?#][^'"]*)?\1/gu;

function outputPaths(distDirectory: string, target: string): string[] {
  const relativeTarget = decodeURIComponent(target.slice(1));
  const filePath = path.join(distDirectory, relativeTarget);
  return relativeTarget.endsWith("/")
    ? [path.join(filePath, "index.html")]
    : [filePath, path.join(filePath, "index.html")];
}

function siteOwnedMarkup(html: string, config: SiteLinkConfig): string {
  // Webring previews are sanitized HTML fetched from other sites. A relative
  // link in that content belongs to the source site, not sjer.red.
  return config.stripWebringSummary === true
    ? html.replaceAll(
        /<p\s[^>]*class=(['"])[^'"]*summary[^'"]*\1[^>]*>[\s\S]*?<\/p>(?:\s*<\/p>)?/gu,
        "",
      )
    : html;
}

function isAllowedExternal(target: string, config: SiteLinkConfig): boolean {
  if (config.externalExactPaths?.includes(target) === true) {
    return true;
  }
  return (
    config.externalPrefixes?.some((prefix) => target.startsWith(prefix)) ===
    true
  );
}

function stripBasePath(
  target: string,
  basePath: string | undefined,
): string | undefined {
  if (basePath === undefined) {
    return target;
  }
  if (target === basePath) {
    return "/";
  }
  if (target.startsWith(`${basePath}/`)) {
    return target.slice(basePath.length);
  }
  return undefined;
}

export async function checkBuiltInternalLinks(
  siteName: string | undefined,
  distDirectory: string,
): Promise<{ checked: number; broken: string[] }> {
  const config = siteName === undefined ? undefined : SITE_CONFIGS[siteName];
  if (siteName === undefined || config === undefined) {
    throw new Error(
      `Expected a supported site name (${Object.keys(SITE_CONFIGS).join(", ")}), received ${siteName ?? "nothing"}`,
    );
  }

  const htmlFiles = [
    ...new Bun.Glob("**/*.html").scanSync({
      cwd: distDirectory,
      onlyFiles: true,
    }),
  ].toSorted();

  if (htmlFiles.length === 0) {
    throw new Error(`No built HTML files found in ${distDirectory}`);
  }

  const broken: string[] = [];
  let checked = 0;
  const existsCache = new Map<string, boolean>();

  async function targetExists(normalizedTarget: string): Promise<boolean> {
    const cached = existsCache.get(normalizedTarget);
    if (cached !== undefined) {
      return cached;
    }
    const candidateResults = await Promise.all(
      outputPaths(distDirectory, normalizedTarget).map((candidate) =>
        Bun.file(candidate).exists(),
      ),
    );
    const exists = candidateResults.some(Boolean);
    existsCache.set(normalizedTarget, exists);
    return exists;
  }

  async function checkHtmlFile(
    htmlFile: string,
    siteConfig: SiteLinkConfig,
  ): Promise<void> {
    const html = siteOwnedMarkup(
      await Bun.file(path.join(distDirectory, htmlFile)).text(),
      siteConfig,
    );
    for (const match of html.matchAll(ATTRIBUTE_PATTERN)) {
      const target = match[2];
      if (
        target === undefined ||
        target.startsWith("//") ||
        isAllowedExternal(target, siteConfig)
      ) {
        continue;
      }
      checked += 1;
      const normalized = stripBasePath(target, siteConfig.basePath);
      if (normalized === undefined || !(await targetExists(normalized))) {
        broken.push(`${htmlFile} -> ${target}`);
      }
    }
  }

  for (const htmlFile of htmlFiles) {
    await checkHtmlFile(htmlFile, config);
  }

  if (broken.length > 0) {
    throw new Error(
      `${siteName} has ${String(broken.length)} broken internal link(s):\n${broken.join("\n")}`,
    );
  }

  return { checked, broken };
}

if (import.meta.main) {
  const siteName = Bun.argv[2];
  const distDirectory = path.join(process.cwd(), "dist");
  const { checked } = await checkBuiltInternalLinks(siteName, distDirectory);
  console.log(
    `${siteName ?? ""}: checked ${String(checked)} built internal page and asset links`,
  );
}
