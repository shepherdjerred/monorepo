package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead;
import com.shepherdjerred.thestorm.sndbots.app.SndBotsAnalyticsRead;
import java.util.List;

/** Search and Destroy domain rows as their wire snapshots. */
final class RwfWire {

  private RwfWire() {}

  static List<StatsWire.RwfBotSnapshot> bots(
      List<SndBotsAnalyticsRead.BotPersonalitySummary> bots) {
    return bots.stream()
        .map(b ->
            new StatsWire.RwfBotSnapshot(
                b.personalityId(),
                b.displayName(),
                Math.max(0, b.matches()),
                Math.max(0, b.wins()),
                Math.max(0, b.kills()),
                Math.max(0, b.deaths()),
                Math.max(0, b.plants()),
                Math.max(0, b.defuses()),
                b.mu(),
                Math.max(0.0, b.sigma())))
        .toList();
  }

  static List<StatsWire.RwfMapSnapshot> maps(List<SndAnalyticsRead.MapSummaryRow> maps) {
    return maps.stream()
        .map(m ->
            new StatsWire.RwfMapSnapshot(
                m.mapId(),
                Math.max(0, m.matches()),
                Math.max(0, m.redWins()),
                Math.max(0, m.blueWins()),
                Math.max(0, m.draws()),
                Math.max(0L, m.avgDurationMs()),
                Math.max(0, m.totalKills()),
                Math.max(0, m.totalArms()),
                Math.max(0, m.totalDefuses())))
        .toList();
  }
}
