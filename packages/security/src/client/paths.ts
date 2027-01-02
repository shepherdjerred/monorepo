/**
 * Route path builders for the Hub Security module.
 * All paths live under `/security`.
 */
export const SECURITY_BASE_PATH = "/security";

export function projectTriagePath(
  projectSlug: string,
  tab: "overview" | "decisions",
): string {
  return `${projectSurfacePath(projectSlug)}/${tab}`;
}

export function allFindingsPath(): string {
  return `${SECURITY_BASE_PATH}/findings`;
}

export function projectSurfacePath(
  projectSlug: string,
  pointId?: string,
): string {
  const base = `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}`;
  return pointId === undefined
    ? base
    : `${base}?point=${encodeURIComponent(pointId)}`;
}

export function projectFindingsPath(projectSlug: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/findings`;
}

export function findingDetailPath(projectSlug: string, ref: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/findings/${encodeURIComponent(ref)}`;
}

export function projectScansPath(projectSlug: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/scans`;
}

export function projectLearningsPath(projectSlug: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/learnings`;
}

export function projectSettingsPath(projectSlug: string): string {
  return `${SECURITY_BASE_PATH}/${encodeURIComponent(projectSlug)}/settings`;
}

const DEFAULT_GITHUB_REPO = "https://github.com/shepherdjerred/monorepo";

function normalizeGithubRepoBase(repoUrl?: string | null): string | null {
  if (repoUrl === null || repoUrl === undefined || repoUrl.trim() === "") {
    return DEFAULT_GITHUB_REPO;
  }
  try {
    const parsed = new URL(repoUrl.trim());
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.hostname !== "github.com"
    ) {
      return null;
    }
    const parts = parsed.pathname
      .replace(/\.git$/u, "")
      .split("/")
      .filter((segment) => segment.length > 0);
    if (parts.length < 2) return null;
    return `https://github.com/${encodeURIComponent(parts[0] ?? "")}/${encodeURIComponent(parts[1] ?? "")}`;
  } catch {
    return null;
  }
}

export const securityLinks = {
  trackerIssue(issueKey: string): string {
    return `/issues/${encodeURIComponent(issueKey.trim())}`;
  },
  findingCliCommand(identifier: string): string {
    return `toolkit security findings get ${identifier.trim()}`;
  },
  githubCommit(
    commit: string | null | undefined,
    repoUrl?: string | null,
  ): string | null {
    if (commit === null || commit === undefined) return null;
    const trimmed = commit.trim();
    if (trimmed === "") return null;
    const base = normalizeGithubRepoBase(repoUrl);
    if (base === null) return null;
    return `${base}/commit/${encodeURIComponent(trimmed)}`;
  },
  githubPullRequest(
    prNumber: number | null | undefined,
    repoUrl?: string | null,
  ): string | null {
    if (
      prNumber === null ||
      prNumber === undefined ||
      !Number.isSafeInteger(prNumber) ||
      prNumber <= 0
    ) {
      return null;
    }
    const base = normalizeGithubRepoBase(repoUrl);
    if (base === null) return null;
    return `${base}/pull/${String(prNumber)}`;
  },
};

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function resolveSessionStorage(
  storage?: DraftStorage | null,
): DraftStorage | null {
  if (storage !== undefined) return storage;
  if (typeof sessionStorage === "undefined") return null;
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

export const notesDrafts = {
  pointKey(pointId: string): string {
    return `security:draft:point-notes:${pointId}`;
  },
  findingKey(findingId: string): string {
    return `security:draft:finding-notes:${findingId}`;
  },
  read(key: string, storage?: DraftStorage | null): string | null {
    const target = resolveSessionStorage(storage);
    if (target === null) return null;
    try {
      return target.getItem(key);
    } catch {
      return null;
    }
  },
  write(key: string, value: string, storage?: DraftStorage | null): void {
    const target = resolveSessionStorage(storage);
    if (target === null) return;
    try {
      target.setItem(key, value);
    } catch {
      // Ignore storage quota or private-mode restrictions.
    }
  },
  clear(key: string, storage?: DraftStorage | null): void {
    const target = resolveSessionStorage(storage);
    if (target === null) return;
    try {
      target.removeItem(key);
    } catch {
      // Ignore storage errors.
    }
  },
};
