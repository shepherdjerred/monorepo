/**
 * Feedback messaging helpers.
 *
 * Used when the bot is removed from a server to invite the owner to tell us
 * why, so we can improve. Always links to the persistent web form.
 */

import { getDashboardUrl } from "#src/discord/commands/links.ts";

export function getFeedbackUrl(): string {
  return `${getDashboardUrl()}feedback`;
}

/**
 * Build the DM body asking a former server owner for feedback after removal.
 */
export function buildFeedbackRequestMessage(guildName: string): string {
  return `👋 **Sorry to see Scout go from ${guildName}**

Scout was just removed from your server. We'd love to know why — your feedback genuinely helps us improve.

**What could we have done better?** Let us know here:
${getFeedbackUrl()}

If this was a mistake, you can re-invite Scout any time and set things back up with \`/setup\` or the web dashboard. Thanks for giving it a try!

*This is an automated message. If you can still message Scout, replies also go to the Scout team's private support inbox.*`;
}
export function supportReplyText(body: string): string {
  const history = getFeedbackUrl();
  return body.length <= 1600
    ? `Scout team replied:\n\n${body}\n\nView your conversation: ${history}`
    : `Scout team replied. Read the full reply in your private conversation: ${history}`;
}
