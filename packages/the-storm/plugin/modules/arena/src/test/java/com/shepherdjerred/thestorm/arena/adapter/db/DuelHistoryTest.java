package com.shepherdjerred.thestorm.arena.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport.Point;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelTally;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelTally.Action;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

final class DuelHistoryTest {
  @TempDir Path directory;
  private final UUID red = UUID.randomUUID();
  private final UUID blue = UUID.randomUUID();
  private static final Point CENTER = new Point(2, 3, 4);
  private static final Action HIT = new Action("melee", "iron_sword", 4);
  private final DuelTally stats = new DuelTally(InstantSource.fixed(Instant.ofEpochMilli(1000)));

  private DuelReport result(String visibility) {
    var game =
        new Duel(
            red, DuelRules.defaults(Duel.Size.ONE, Duel.Gear.FAIR).with("visibility", visibility));
    game.invite(blue);
    game.join(blue, Duel.Team.BLUE);
    game.ready(red);
    game.ready(blue);
    game.countdown();
    var tally = new DuelTally(InstantSource.fixed(Instant.ofEpochMilli(1000)));
    tally.roster(game, id -> id.equals(red) ? "Ruby" : "Cobalt");
    game.fight();
    tally.fight(game);
    tally.hit(red, blue, HIT, CENTER);
    tally.death(blue, red, CENTER);
    game.defeat(blue);
    tally.roundEnd(game, "red", false);
    return tally.report("the-pit", game).orElseThrow();
  }

  @Test
  void exportSurvivesRestartAndSkipsPrivateResultsAndDuplicateRetries() {
    var file = directory.resolve("history.db");
    var id = UUID.randomUUID();
    var result = result("public");
    try (var db = StormDatabase.open(file)) {
      db.migrate("arena", getClass().getClassLoader());
      var history = new JooqDuelHistory(db);
      assertThat(history.record(UUID.randomUUID(), result("private")).join()).isTrue();
      assertThat(history.record(id, result).join()).isTrue();
      assertThat(history.record(id, result).join()).isFalse();
    }
    try (var db = StormDatabase.open(file)) {
      var history = new JooqDuelHistory(db);
      assertThat(history.visible(red, true).join()).hasSize(2);
      assertThat(history.visible(blue, false).join()).containsExactly(result.withEvents(List.of()));
      assertThat(history.visible(UUID.randomUUID(), true).join()).hasSize(1);
      var exported = history.after(0, 10).join();
      assertThat(exported).hasSize(1);
      var row = exported.getFirst();
      assertThat(row.matchId()).isEqualTo(id);
      assertThat(JooqDuelHistory.JSON.readValue(row.json(), DuelReport.class)).isEqualTo(result);
      var exportedMatch = JsonMapper.builder().build().readTree(row.json());
      assertThat(exportedMatch.required("winner").asString())
          .isEqualTo(result.outcome().score().winner());
      assertThat(exportedMatch.required("host").asString()).isEqualTo(red.toString());
      var hit = exportedMatch.required("events").required(0);
      assertThat(hit.required("kind").asString()).isEqualTo("hit");
      assertThat(hit.required("x").asInt()).isEqualTo(CENTER.x());
      assertThat(hit.required("target").asString()).isEqualTo(blue.toString());
      assertThat(history.after(row.sequence(), 10).join()).isEmpty();
      new JooqPlayerReset(db).reset(red).join();
      assertThat(history.visible(blue, true).join()).isEmpty();
      assertThat(history.after(0, 10).join()).isEmpty();
    }
  }

  @Test
  void fullRosterSurvivesCountdownDepartureAndEventCapDoesNotLoseTotals() {
    var partner = UUID.randomUUID();
    var other = UUID.randomUUID();
    var game = new Duel(red, Duel.Size.TWO, Duel.Gear.FAIR);
    game.join(partner, Duel.Team.RED);
    game.join(blue, Duel.Team.BLUE);
    game.join(other, Duel.Team.BLUE);
    game.players().keySet().forEach(game::ready);
    game.countdown();
    stats.roster(game, id -> "Fighter");
    game.leave(other);
    stats.leave(other, CENTER);
    assertThat(stats.report("fort-ember", game)).isEmpty();
    game.fight();
    stats.fight(game);
    stats.watch(other);
    stats.unwatch(other);
    stats.watch(other);
    stats.hit(partner, blue, HIT, CENTER);
    for (int i = 0; i < 4001; i++) stats.hit(red, blue, HIT, CENTER);
    stats.death(blue, red, CENTER);
    game.defeat(blue);
    stats.roundEnd(game, "red", false);
    var report = stats.report("fort-ember", game).orElseThrow();
    assertThat(report.roster().players()).hasSize(4);
    assertThat(report.roster().audience().spectators()).isOne();
    assertThat(report.events()).hasSize(4000);
    assertThat(stats.leader().orElseThrow().stats())
        .containsEntry("kills", 1.0)
        .containsEntry("hits", 4001.0);
    assertThat(
            report.roster().players().stream()
                .filter(p -> p.uuid().equals(partner))
                .findFirst()
                .orElseThrow()
                .stats())
        .containsEntry("assists", 1.0);
  }
}
