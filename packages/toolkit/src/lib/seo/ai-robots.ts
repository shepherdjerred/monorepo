import type { SeoIssue } from "./html.ts";

export type BotPolicyCategory = "search" | "ai-search" | "ai-training";

export type TrackedBotSpec = {
  readonly bot: string;
  readonly category: BotPolicyCategory;
};

export const TRACKED_ROBOTS_BOTS: readonly TrackedBotSpec[] = [
  // Traditional search engines (blocking is an error)
  { bot: "Googlebot", category: "search" },
  { bot: "Bingbot", category: "search" },
  // AI search & citation fetchers (blocking is a warning)
  { bot: "OAI-SearchBot", category: "ai-search" },
  { bot: "ChatGPT-User", category: "ai-search" },
  { bot: "Claude-SearchBot", category: "ai-search" },
  { bot: "PerplexityBot", category: "ai-search" },
  // AI training crawlers (informational policy summary)
  { bot: "GPTBot", category: "ai-training" },
  { bot: "ClaudeBot", category: "ai-training" },
  { bot: "CCBot", category: "ai-training" },
  { bot: "Google-Extended", category: "ai-training" },
];

const WARN_AI_SEARCH_BOTS = new Set([
  "OAI-SearchBot",
  "PerplexityBot",
  "Claude-SearchBot",
]);

export type BotRobotsDecision = {
  readonly bot: string;
  readonly category: BotPolicyCategory;
  readonly allowed: boolean;
  readonly matchedAgent: string | null;
  readonly matchedRule: string | null;
};

export type RobotsAiPolicy = {
  readonly bots: BotRobotsDecision[];
  readonly searchBlocked: string[];
  readonly aiSearchBlocked: string[];
  readonly aiTrainingBlocked: string[];
};

type RobotsRule = {
  readonly kind: "allow" | "disallow";
  readonly path: string;
};

type RobotsGroup = {
  readonly agents: string[];
  readonly rules: RobotsRule[];
};

function parseRobotsGroups(body: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let sawRuleInGroup = false;

  for (const rawLine of body.split(/\r?\n/u)) {
    const line = rawLine.split("#")[0]?.trim() ?? "";
    const colon = line.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (directive === "user-agent" && value.length > 0) {
      if (current === null || sawRuleInGroup) {
        current = { agents: [value], rules: [] };
        groups.push(current);
        sawRuleInGroup = false;
      } else {
        current.agents.push(value);
      }
      continue;
    }

    if (
      current !== null &&
      (directive === "allow" || directive === "disallow")
    ) {
      sawRuleInGroup = true;
      current.rules.push({ kind: directive, path: value });
    }
  }

  return groups;
}

function escapeRegexChar(ch: string): string {
  return /[.+?^${}()|[\]\\]/u.test(ch) ? `\\${ch}` : ch;
}

function ruleMatchesRoot(pattern: string): boolean {
  if (pattern.length === 0) {
    return false;
  }
  if (pattern === "/" || pattern === "/*") {
    return true;
  }
  const anchoredEnd = pattern.endsWith("$");
  const core = anchoredEnd ? pattern.slice(0, -1) : pattern;
  let regexSource = "^";
  for (const ch of core) {
    regexSource += ch === "*" ? ".*" : escapeRegexChar(ch);
  }
  if (anchoredEnd) {
    regexSource += "$";
  }
  return new RegExp(regexSource, "u").test("/");
}

function pickBestRuleForRoot(rules: readonly RobotsRule[]): RobotsRule | null {
  let best: RobotsRule | null = null;
  for (const rule of rules) {
    if (!ruleMatchesRoot(rule.path)) {
      continue;
    }
    if (best === null) {
      best = rule;
      continue;
    }
    const ruleLen = rule.path.length;
    const bestLen = best.path.length;
    if (
      ruleLen > bestLen ||
      (ruleLen === bestLen && rule.kind === "allow" && best.kind === "disallow")
    ) {
      best = rule;
    }
  }
  return best;
}

function evaluateBotOnRoot(
  spec: TrackedBotSpec,
  groups: readonly RobotsGroup[],
): BotRobotsDecision {
  const botLower = spec.bot.toLowerCase();
  const specificRules: RobotsRule[] = [];
  let matchedSpecificAgent: string | null = null;
  const wildcardRules: RobotsRule[] = [];

  for (const group of groups) {
    for (const agent of group.agents) {
      const lowered = agent.toLowerCase();
      if (lowered === botLower) {
        matchedSpecificAgent = agent;
        specificRules.push(...group.rules);
      } else if (lowered === "*") {
        wildcardRules.push(...group.rules);
      }
    }
  }

  const rulesToUse =
    matchedSpecificAgent === null ? wildcardRules : specificRules;
  const matchedAgent =
    matchedSpecificAgent ?? (wildcardRules.length > 0 ? "*" : null);

  if (rulesToUse.length === 0) {
    return {
      bot: spec.bot,
      category: spec.category,
      allowed: true,
      matchedAgent,
      matchedRule: null,
    };
  }

  const best = pickBestRuleForRoot(rulesToUse);
  if (best === null) {
    return {
      bot: spec.bot,
      category: spec.category,
      allowed: true,
      matchedAgent,
      matchedRule: null,
    };
  }

  return {
    bot: spec.bot,
    category: spec.category,
    allowed: best.kind === "allow",
    matchedAgent,
    matchedRule: `${best.kind === "allow" ? "Allow" : "Disallow"}: ${best.path}`,
  };
}

/** Evaluate per-bot allow/disallow policy on `/` from raw robots.txt text. */
export function evaluateRobotsAiPolicy(robotsBody: string): RobotsAiPolicy {
  const groups = parseRobotsGroups(robotsBody);
  const bots = TRACKED_ROBOTS_BOTS.map((spec) =>
    evaluateBotOnRoot(spec, groups),
  );
  const searchBlocked = bots
    .filter((entry) => entry.category === "search" && !entry.allowed)
    .map((entry) => entry.bot);
  const aiSearchBlocked = bots
    .filter((entry) => entry.category === "ai-search" && !entry.allowed)
    .map((entry) => entry.bot);
  const aiTrainingBlocked = bots
    .filter((entry) => entry.category === "ai-training" && !entry.allowed)
    .map((entry) => entry.bot);

  return { bots, searchBlocked, aiSearchBlocked, aiTrainingBlocked };
}

export function emptyRobotsAiPolicy(): RobotsAiPolicy {
  return evaluateRobotsAiPolicy("");
}

/** Emit SEO issues when search engines or AI search/citation bots are blocked on `/`. */
export function collectRobotsPolicyIssues(
  policy: RobotsAiPolicy,
  robotsUrl: string,
  issues: SeoIssue[],
): void {
  if (policy.searchBlocked.length > 0) {
    issues.push({
      severity: "error",
      code: "robots-search-bot-blocked",
      message: `robots.txt blocks search engine bot(s) on /: ${policy.searchBlocked.join(", ")}`,
      url: robotsUrl,
    });
  }

  const blockedCitationBots = policy.aiSearchBlocked.filter((bot) =>
    WARN_AI_SEARCH_BOTS.has(bot),
  );
  if (blockedCitationBots.length > 0) {
    issues.push({
      severity: "warning",
      code: "robots-ai-search-blocked",
      message: `robots.txt blocks AI search/citation bot(s) on /: ${blockedCitationBots.join(", ")}`,
      url: robotsUrl,
    });
  }
}
