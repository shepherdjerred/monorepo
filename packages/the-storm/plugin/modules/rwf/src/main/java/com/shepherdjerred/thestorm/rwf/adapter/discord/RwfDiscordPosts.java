package com.shepherdjerred.thestorm.rwf.adapter.discord;

import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.discord.app.RwfDeathEvent;
import com.shepherdjerred.thestorm.discord.app.RwfMatchResult;
import com.shepherdjerred.thestorm.rwf.app.MatchHeadlines;
import com.shepherdjerred.thestorm.rwf.app.MatchNotification;
import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/** Posts match headlines to Discord. Main thread; failures are logged, never thrown. */
public final class RwfDiscordPosts {

  private final MatchHeadlines headlines = new MatchHeadlines();
  private final DiscordRelay relay;
  private final Map<String, String> mapNames;
  private final ComponentLogger logger;

  /**
   * @param mapNames every map id the match can choose, to its display name
   */
  public RwfDiscordPosts(DiscordRelay relay, Map<String, String> mapNames, ComponentLogger logger) {
    this.relay = relay;
    this.mapNames = Map.copyOf(mapNames);
    this.logger = logger;
  }

  public void accept(MatchNotification notification) {
    try {
      headlines.accept(notification).forEach(this::post);
      relay.onActivity("rwf", MatchHeadlines.activity(notification.after()));
    } catch (RuntimeException e) {
      logger.error(Component.text("rwf: posting a match to Discord failed"), e);
    }
  }

  private void post(MatchHeadlines.Headline headline) {
    switch (headline) {
      case MatchHeadlines.Headline.LobbyOpened(var player) -> relay.onRwfLobbyOpened(player);
      case MatchHeadlines.Headline.Started(var mapId, var players) ->
          relay.onRwfMatchStarted(mapName(mapId), players);
      case MatchHeadlines.Headline.Death(var template, var victim, var killer) ->
          relay.onRwfDeath(new RwfDeathEvent(template, victim, killer));
      case MatchHeadlines.Headline.Killstreak(var player, var kills, var reward) ->
          relay.onRwfKillstreak(player, kills, reward);
      case MatchHeadlines.Headline.BombArmed(var players, var owner, var nuke) ->
          relay.onRwfBombArmed(
              players,
              nuke
                  ? RwfCopy.discordBombArmedNuke()
                  : RwfCopy.discordBombArmedTeam(owner.orElseThrow()));
      case MatchHeadlines.Headline.BombDefused(var players, var owner, var nuke) ->
          relay.onRwfBombDefused(
              players,
              nuke
                  ? RwfCopy.discordBombDefusedNuke(owner.orElseThrow())
                  : RwfCopy.discordBombDefusedTeam());
      case MatchHeadlines.Headline.BombExploded(var team, var nuke) ->
          relay.onRwfBombExploded(team, nuke);
      case MatchHeadlines.Headline.LastManStanding(var player, var team) ->
          relay.onRwfLastManStanding(player, team);
      case MatchHeadlines.Headline.Finished finished ->
          relay.onRwfMatchEnded(
              new RwfMatchResult(
                  mapName(finished.mapId()),
                  finished.winner().map(TeamColor::displayName),
                  finished.winners(),
                  finished.players(),
                  finished.length(),
                  finished.humans()));
    }
  }

  private String mapName(String id) {
    var name = mapNames.get(id);
    if (name == null) {
      throw new IllegalStateException("match ended on unknown map " + id);
    }
    return name;
  }
}
