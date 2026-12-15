export type UpstreamRepoIdentity = {
  readonly owner: string;
  readonly name: string;
};

const XML_ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

export function normalizeDirectory(
  raw: string | undefined,
): string | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.trim().replaceAll(/^\/+|\/+$/gu, "");
  return cleaned === "" || cleaned.split("/").includes("..")
    ? undefined
    : cleaned;
}

export function decodeXmlEntities(raw: string): string {
  return raw
    .replaceAll(/<!\[CDATA\[([\s\S]*?)\]\]>/gu, "$1")
    .replaceAll(/&(?:amp|lt|gt|quot|apos);/gu, (m) => XML_ENTITIES[m] ?? m)
    .replaceAll(/&#(\d+);/gu, (_, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) && n >= 32 && n <= 0x10_ff_ff
        ? String.fromCodePoint(n)
        : " ";
    });
}

export function cleanMavenXmlValue(
  raw: string | undefined,
): string | undefined {
  if (raw === undefined) return undefined;
  const decoded = decodeXmlEntities(raw).trim();
  return decoded === "" || decoded.includes("${") ? undefined : decoded;
}

export function parseDockerImageRef(
  rawImage: string,
  parseSlug: (slug: string | undefined) => UpstreamRepoIdentity | undefined,
): {
  readonly registryLabel?: string | undefined;
  readonly registryUrl?: string | undefined;
  readonly inferredRepo?: UpstreamRepoIdentity | undefined;
} {
  const twoSegmentRepo = (path: string): UpstreamRepoIdentity | undefined => {
    const [owner, name] = path.split("/").filter(Boolean);
    return owner !== undefined && name !== undefined
      ? parseSlug(`${owner}/${name}`)
      : undefined;
  };
  const withoutDigest = (rawImage.trim().split("@")[0] ?? rawImage).trim();
  const lastColon = withoutDigest.lastIndexOf(":");
  const path =
    lastColon > withoutDigest.lastIndexOf("/")
      ? withoutDigest.slice(0, lastColon)
      : withoutDigest;
  const lower = path.toLowerCase();
  if (lower.startsWith("ghcr.io/")) {
    const rest = path.slice("ghcr.io/".length);
    return { inferredRepo: twoSegmentRepo(rest) };
  }
  if (lower.startsWith("lscr.io/")) {
    const rest = path.slice("lscr.io/".length);
    return {
      registryLabel: "Docker Hub Tags",
      registryUrl: `https://hub.docker.com/r/${rest}/tags`,
      inferredRepo: twoSegmentRepo(rest),
    };
  }
  if (lower.startsWith("quay.io/")) {
    const rest = path.slice("quay.io/".length);
    return {
      registryLabel: "Quay.io",
      registryUrl: `https://quay.io/repository/${rest}`,
      inferredRepo: twoSegmentRepo(rest),
    };
  }
  if (lower.startsWith("public.ecr.aws/")) {
    return {
      registryLabel: "ECR Public",
      registryUrl: `https://gallery.ecr.aws/${path.slice("public.ecr.aws/".length)}`,
    };
  }
  const explicitDockerIo = /^(?:index\.)?docker\.io\//iu.test(path);
  const stripped = path.replace(/^(?:index\.)?docker\.io\//iu, "");
  if ((stripped.split("/")[0] ?? "").includes(".")) return {};
  if (stripped.startsWith("library/")) {
    return {
      registryLabel: "Docker Hub",
      registryUrl: `https://hub.docker.com/_/${stripped.replace(/^library\//iu, "")}`,
    };
  }
  if (!stripped.includes("/")) {
    return explicitDockerIo
      ? {
          registryLabel: "Docker Hub",
          registryUrl: `https://hub.docker.com/_/${stripped}`,
        }
      : {};
  }
  return {
    ...(explicitDockerIo
      ? {
          registryLabel: "Docker Hub",
          registryUrl: `https://hub.docker.com/r/${stripped}`,
        }
      : {}),
    inferredRepo: parseSlug(stripped),
  };
}
