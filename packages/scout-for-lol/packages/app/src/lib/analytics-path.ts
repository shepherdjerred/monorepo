/**
 * Collapse dynamic route segments to templates so pageviews group by shape
 * instead of exposing guild/report/player identifiers.
 */
export function normalizePath(pathname: string): string {
  const normalized = pathname
    .replace(/^\/players\/[^/]+/, "/players/:playerId")
    .replace(
      /^\/players\/:playerId\/matches\/[^/]+/,
      "/players/:playerId/matches/:matchId",
    )
    .replace(
      /^\/champions\/[^/]+\/[^/]+\/vs\/[^/]+/,
      "/champions/:championId/:lane/vs/:opponentChampionId",
    )
    .replace(/^\/champions\/[^/]+/, "/champions/:championId")
    .replace(/^\/compare\/[^/]+\/[^/]+/, "/compare/:left/:right")
    .replace(/^\/live\/[^/]+/, "/live/:riotMatchId")
    .replace(/^\/(halls|servers)\/[^/]+/, "/$1/:guildId")
    .replace(/^\/challenge-runs\/[^/]+/, "/challenge-runs/:runId")
    .replace(/^\/challenges\/drafts\/[^/]+/, "/challenges/drafts/:draftId")
    .replace(
      /^\/challenges\/(?!drafts(?:\/|$))[^/]+/,
      "/challenges/:templateId",
    )
    .replace(/^\/duels\/[^/]+/, "/duels/:guildId")
    .replace(
      /^\/duels\/:guildId\/events\/[^/]+/,
      "/duels/:guildId/events/:eventId",
    )
    .replace(
      /^\/duels\/:guildId\/series\/[^/]+/,
      "/duels/:guildId/series/:seriesId",
    )
    .replace(/^\/g\/[^/]+/, "/g/:guildId")
    .replace(/^\/g\/:guildId\/players\/[^/]+/, "/g/:guildId/players/:alias")
    .replace(
      /^\/g\/:guildId\/channels\/[^/]+/,
      "/g/:guildId/channels/:channelId",
    )
    .replace(
      /\/competitions\/(?!new(?:\/|$))[^/]+/,
      "/competitions/:competitionId",
    )
    .replace(
      /\/reports\/(?!new(?:\/|$)|help(?:\/|$))[^/]+/,
      "/reports/:reportId",
    )
    .replace(/^\/dares\/(?!settings$)[^/]+/, "/dares/:dareId")
    // Share token first, so the conversation rule's lookahead then sees the
    // already-templated `s` segment. The token is the share credential — it
    // is templated away before anything reaches analytics.
    .replace(/^\/explore\/s\/[^/]+/, "/explore/s/:shareToken")
    .replace(/^\/explore\/matches\/[^/]+/, "/explore/matches/:matchId")
    .replace(
      /^\/explore\/(?!s(?:\/|$)|matches(?:\/|$))[^/]+/,
      "/explore/:conversationId",
    );
  const knownRoute =
    /^(?:\/|\/(?:login|welcome|installed|manage|competitions|reports)|\/explore(?:\/(?::conversationId|s\/:shareToken|matches\/:matchId))?|\/players(?:\/:playerId(?:\/matches\/:matchId)?)?|\/champions(?:\/:championId(?:\/:lane\/vs\/:opponentChampionId)?)?|\/compare\/:left\/:right|\/live(?:\/:riotMatchId)?|\/servers\/:guildId|\/halls\/:guildId|\/challenges(?:\/(?:drafts\/:draftId|:templateId))?|\/clash|\/challenge-runs\/:runId|\/duels\/:guildId(?:\/(?:events\/:eventId(?:\/standings)?|series\/:seriesId|head-to-head))?|\/dares(?:\/(?:settings|:dareId))?|\/g\/:guildId(?:\/(?:access|audit|add-player|subscriptions|channels\/:channelId|players(?:\/:alias(?:\/manage)?)?|competitions(?:\/(?:new|:competitionId(?:\/edit)?))?|reports(?:\/(?:new|help|:reportId(?:\/edit)?))?|hall-of-fame)?)?)$/;
  return knownRoute.test(normalized) ? normalized : "/not-found";
}
