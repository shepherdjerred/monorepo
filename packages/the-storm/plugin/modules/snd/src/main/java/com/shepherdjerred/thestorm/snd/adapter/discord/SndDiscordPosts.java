package com.shepherdjerred.thestorm.snd.adapter.discord;

import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.discord.app.SndDeathEvent;
import com.shepherdjerred.thestorm.discord.app.SndMatchResult;
import com.shepherdjerred.thestorm.snd.app.MatchHeadlines;
import com.shepherdjerred.thestorm.snd.app.MatchNotification;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/** Posts match headlines to Discord. Main thread; failures are logged, never thrown. */
public final class SndDiscordPosts {

  private final MatchHeadlines headlines = new MatchHeadlines();
  private final DiscordRelay relay;
  private final Map<String, String> mapNames;
  private final ComponentLogger logger;

  /**
   * @param mapNames every map id the match can choose, to its display name
   */
  public SndDiscordPosts(DiscordRelay relay, Map<String, String> mapNames, ComponentLogger logger) {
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
          relay.onRwfDeath(new SndDeathEvent(template, victim, killer));
      case MatchHeadlines.Headline.Killstreak(var player, var kills, var reward) ->
          relay.onRwfKillstreak(player, kills, reward);
      case MatchHeadlines.Headline.BombArmed(var players, var owner, var nuke) ->
          relay.onRwfBombArmed(
              players,
              nuke
                  ? SndCopy.discordBombArmedNuke()
                  : SndCopy.discordBombArmedTeam(owner.orElseThrow()));
      case MatchHeadlines.Headline.BombDefused(var players, var owner, var nuke) ->
          relay.onRwfBombDefused(
              players,
              nuke
                  ? SndCopy.discordBombDefusedNuke(owner.orElseThrow())
                  : SndCopy.discordBombDefusedTeam());
      case MatchHeadlines.Headline.BombExploded(var team, var nuke) ->
          relay.onRwfBombExploded(team, nuke);
      case MatchHeadlines.Headline.LastManStanding(var player, var team) ->
          relay.onRwfLastManStanding(player, team);
      case MatchHeadlines.Headline.Finished finished ->
          relay.onRwfMatchEnded(
              new SndMatchResult(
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
