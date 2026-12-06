const BOT_USER_AGENT_PATTERNS: readonly RegExp[] = [
  /\bgooglebot\b/iu,
  /\bbingbot\b/iu,
  /\byandex(?:bot|images|mobilebot)\b/iu,
  /\bduckduckbot\b/iu,
  /\bbaiduspider\b/iu,
  /\bslurp\b/iu,
  /\bslackbot\b/iu,
  /\bdiscordbot\b/iu,
  /\btwitterbot\b/iu,
  /\bfacebookexternalhit\b/iu,
  /\bfacebot\b/iu,
  /\blinkedinbot\b/iu,
  /\bwhatsapp\b/iu,
  /\btelegrambot\b/iu,
  /\bahrefsbot\b/iu,
  /\bsemrushbot\b/iu,
  /\bmj12bot\b/iu,
  /\bdotbot\b/iu,
  /\bpetalbot\b/iu,
  /\bbytespider\b/iu,
  /\bgptbot\b/iu,
  /\bclaudebot\b/iu,
  /\banthropic-ai\b/iu,
  /\bperplexitybot\b/iu,
  /\bccbot\b/iu,
  /\bapplebot\b/iu,
  /\bamazonbot\b/iu,
  /\bheadlesschrome\b/iu,
  /\bphantomjs\b/iu,
  /\bpuppeteer\b/iu,
  /\bplaywright\b/iu,
  /\bselenium\b/iu,
  /\bwebdriver\b/iu,
  /\bcurl\//iu,
  /\bwget\//iu,
  /\bpython-requests\b/iu,
  /\bpython-urllib\b/iu,
  /\bgo-http-client\b/iu,
  /\bokhttp\b/iu,
  /\baxios\//iu,
  /\bnode-fetch\b/iu,
  /\bundici\b/iu,
  /\bkube-probe\b/iu,
  /\bprometheus\//iu,
  /\buptimerobot\b/iu,
  /\bpingdom\b/iu,
  /\bstatuscake\b/iu,
  /\bdatadog\b/iu,
  /\bnewrelicpinger\b/iu,
  /\bcheckly\b/iu,
  /\bcloudflare-healthchecks\b/iu,
  /\b(?:crawler|spider|scraper|bot)\b/iu,
];

export type BotDetectionResult = {
  readonly isBot: boolean;
  readonly reason: string | null;
};

/**
 * Deterministic bot/crawler/probe filter based on User-Agent.
 * Only intended for browser (`source === "web"`) events.
 */
export function detectBotUserAgent(
  userAgent: string | null | undefined,
): BotDetectionResult {
  if (userAgent === null || userAgent === undefined) {
    return { isBot: false, reason: null };
  }
  const trimmed = userAgent.trim();
  if (trimmed.length === 0) {
    return { isBot: true, reason: "empty_user_agent" };
  }
  for (const pattern of BOT_USER_AGENT_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (match !== null) {
      return { isBot: true, reason: match[0].toLowerCase() };
    }
  }
  return { isBot: false, reason: null };
}

export function isBotUserAgent(userAgent: string | null | undefined): boolean {
  return detectBotUserAgent(userAgent).isBot;
}
