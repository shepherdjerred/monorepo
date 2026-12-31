package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.stats.domain.ArenaRunMode;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import java.util.UUID;

/** Maps a finished arena run onto the {@code arena_run_completed} wire event. */
public final class ArenaRunMapper {

  private ArenaRunMapper() {}

  public static StatsWire.ArenaRunCompletedEvent toWireEvent(
      ArenaRun run, UUID eventId, UUID runId) {
    return new StatsWire.ArenaRunCompletedEvent(
        "arena_run_completed",
        eventId.toString(),
        run.time().endedAt().toString(),
        runId.toString(),
        run.arena().id(),
        mode(run.arena().mode()).wire(),
        run.time().startedAt().toString(),
        run.time().endedAt().toString(),
        run.furthest(),
        run.victory(),
        0,
        run.fighters().stream().map(ArenaRunMapper::player).toList(),
        null);
  }

  private static ArenaRunMode mode(ArenaRun.Mode mode) {
    return switch (mode) {
      case CLASSIC -> ArenaRunMode.CLASSIC;
      case SURVIVAL -> ArenaRunMode.SURVIVAL;
    };
  }

  private static StatsWire.ArenaRunPlayer player(ArenaRun.Fighter fighter) {
    return new StatsWire.ArenaRunPlayer(
        fighter.who().id().toString(),
        CombatClassifier.boundName(fighter.who().name()),
        fighter.who().arenaClass().orElse(null),
        fighter.combat().kills(),
        fighter.combat().deaths(),
        fighter.earned().crystals(),
        fighter.earned().vaults(),
        fighter.earned().survivalXp(),
        null,
        null);
  }
}
