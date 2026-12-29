import type { RankedRenovateUpdate, RenovateTarget } from "./ranking.ts";

/**
 * Publicly exposed services and their upstream package/path matchers, derived
 * from `packages/homelab/src/platform-model.json` (`publicHostnames`).
 */
const PUBLIC_SERVICE_RULES: readonly {
  readonly hostname: string;
  readonly pathPrefixes: readonly string[];
  readonly packagePatterns: readonly RegExp[];
}[] = [
  {
    hostname: "homeassistant.sjer.red",
    pathPrefixes: ["packages/home-assistant/"],
    packagePatterns: [/home-assistant/iu],
  },
  {
    hostname: "ts-mc.net",
    pathPrefixes: ["packages/storm-forum/"],
    packagePatterns: [/frankenphp|xenforo|^php$/iu],
  },
  {
    hostname: "argocd.sjer.red",
    pathPrefixes: [],
    packagePatterns: [/(?:^|\/)argo-?cd$/iu],
  },
  {
    hostname: "woodpecker.sjer.red",
    pathPrefixes: [],
    packagePatterns: [/woodpecker/iu],
  },
  {
    hostname: "plex.sjer.red",
    pathPrefixes: [],
    packagePatterns: [/(?:^|\/)plex$/iu],
  },
  {
    hostname: "seerr.sjer.red",
    pathPrefixes: [],
    packagePatterns: [/seerr/iu],
  },
  {
    hostname: "livemap.ts-mc.net",
    pathPrefixes: ["packages/the-storm/"],
    packagePatterns: [/minecraft-server|bluemap/iu],
  },
  {
    hostname: "account.ts-mc.net",
    pathPrefixes: ["packages/storm-account/"],
    packagePatterns: [],
  },
  {
    hostname: "stats.ts-mc.net",
    pathPrefixes: ["packages/storm-stats/"],
    packagePatterns: [],
  },
  {
    hostname: "arcade.sjer.red",
    pathPrefixes: ["packages/arcade/"],
    packagePatterns: [],
  },
  {
    hostname: "logging.sjer.red",
    pathPrefixes: ["packages/errors/"],
    packagePatterns: [],
  },
  {
    hostname: "feeds.sjer.red",
    pathPrefixes: ["packages/feeds/"],
    packagePatterns: [],
  },
  {
    hostname: "orange.sjer.red",
    pathPrefixes: ["packages/orange/"],
    packagePatterns: [],
  },
  {
    hostname: "t.sjer.red",
    pathPrefixes: ["packages/analytics/"],
    packagePatterns: [],
  },
  {
    hostname: "streambot.sjer.red",
    pathPrefixes: ["packages/media/", "packages/streambot/"],
    packagePatterns: [],
  },
  {
    hostname: "launcher.glitter-boys.com",
    pathPrefixes: ["packages/glitter-boys-launcher/"],
    packagePatterns: [],
  },
  {
    hostname: "pr-bot.sjer.red",
    pathPrefixes: ["packages/temporal/"],
    packagePatterns: [],
  },
  {
    hostname: "public-edge",
    pathPrefixes: [],
    packagePatterns: [
      /cloudflared|caddy|traefik|nginx|envoy|^oven\/bun$|^node$/iu,
    ],
  },
];

const DEV_ONLY_PATH_PATTERNS = [
  /\.test\.[a-z]+$/iu,
  /\.spec\.[a-z]+$/iu,
  /\.storybook\//iu,
  /^packages\/docs\//iu,
  /^scripts\//iu,
  /^ci\//iu,
];

const DEV_ONLY_PACKAGE_PATTERNS = [
  /^@?storybook/iu,
  /^vitest$/iu,
  /^@vitest\//iu,
  /^playwright/iu,
  /^@playwright\//iu,
  /^oxlint/iu,
  /^oxfmt/iu,
  /^eslint/iu,
  /^prettier/iu,
  /^@types\//iu,
  /^typescript$/iu,
  /^knip$/iu,
  /^jscpd$/iu,
  /^renovate$/iu,
  /^hadolint$/iu,
  /^ruff$/iu,
  /^shellcheck$/iu,
  /^shfmt$/iu,
  /^gitleaks$/iu,
];

export function isDevOnlyTarget(target: RenovateTarget): boolean {
  if (DEV_ONLY_PATH_PATTERNS.some((pattern) => pattern.test(target.filePath))) {
    return true;
  }
  const names = [target.packageName, target.lookupName ?? ""].filter(Boolean);
  return names.some((name) =>
    DEV_ONLY_PACKAGE_PATTERNS.some((pattern) => pattern.test(name)),
  );
}

export function publicExposureForCandidate(
  candidate: Pick<RankedRenovateUpdate, "targets">,
): string[] {
  const hostnames = new Set<string>();
  for (const target of candidate.targets) {
    const names = [target.packageName, target.lookupName ?? ""].filter(Boolean);
    for (const rule of PUBLIC_SERVICE_RULES) {
      const pathMatched = rule.pathPrefixes.some((prefix) =>
        target.filePath.startsWith(prefix),
      );
      const packageMatched = names.some((name) =>
        rule.packagePatterns.some((pattern) => pattern.test(name)),
      );
      if (pathMatched || packageMatched) {
        hostnames.add(rule.hostname);
      }
    }
  }
  return [...hostnames].sort((left, right) => left.localeCompare(right));
}
