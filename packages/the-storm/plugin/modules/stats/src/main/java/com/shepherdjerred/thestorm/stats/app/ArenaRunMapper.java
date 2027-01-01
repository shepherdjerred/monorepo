package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.EmeraldUse;
import com.shepherdjerred.thestorm.stats.domain.ArenaRunMode;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.UUID;
import java.util.stream.Collectors;

/** Maps a finished arena run onto the {@code arena_run_completed} wire event. */
public final class ArenaRunMapper {

  private ArenaRunMapper() {}

  /** The same for every report of one run, so that storm-stats keeps only one. */
  public static UUID eventId(UUID runId) {
    return UUID.nameUUIDFromBytes(("arena-run:" + runId).getBytes(StandardCharsets.UTF_8));
  }

  public static StatsWire.ArenaRunCompletedEvent toWireEvent(ArenaRun run) {
    var survival = run.arena().mode() == ArenaRun.Mode.SURVIVAL;
    return new StatsWire.ArenaRunCompletedEvent(
        "arena_run_completed",
        eventId(run.id()).toString(),
        run.course().endedAt().toString(),
        run.id().toString(),
        run.arena().id(),
        mode(run.arena().mode()).wire(),
        run.course().startedAt().toString(),
        run.course().endedAt().toString(),
        run.furthest(),
        run.victory(),
        0,
        run.fighters().stream().map(fighter -> player(fighter, survival)).toList(),
        survival ? survival(run.course()) : null);
  }

  private static ArenaRunMode mode(ArenaRun.Mode mode) {
    return switch (mode) {
      case CLASSIC -> ArenaRunMode.CLASSIC;
      case SURVIVAL -> ArenaRunMode.SURVIVAL;
    };
  }

  private static SurvivalWire.Run survival(ArenaRun.Course course) {
    var ending =
        switch (course.ending()) {
          case FALLEN -> "fallen";
          case LEFT -> "left";
          case WON -> throw new IllegalArgumentException("a survival run cannot be won");
        };
    return new SurvivalWire.Run(ending, course.districtsOpened());
  }

  private static SurvivalWire.Player survival(ArenaRun.Fighter fighter) {
    var progress = fighter.progress();
    var spent =
        progress.purchases().entrySet().stream()
            .collect(
                Collectors.toUnmodifiableMap(
                    entry -> entry.getKey().name().toLowerCase(Locale.ROOT),
                    entry -> entry.getValue().emeralds()));
    return new SurvivalWire.Player(
        fighter.combat().reached(),
        new SurvivalWire.Purchases(
            spent,
            progress.bought(EmeraldUse.DISTRICTS).times(),
            progress.bought(EmeraldUse.BOXES).times(),
            new SurvivalWire.Upgrades(
                progress.bought(EmeraldUse.AUGMENTS).times(),
                progress.bought(EmeraldUse.NODES).times(),
                progress.bought(EmeraldUse.BOONS).times(),
                progress.talents())),
        fighter.combat().deathCauses());
  }

  private static StatsWire.ArenaRunPlayer player(ArenaRun.Fighter fighter, boolean survival) {
    return new StatsWire.ArenaRunPlayer(
        fighter.who().id().toString(),
        CombatClassifier.boundName(fighter.who().name()),
        fighter.who().arenaClass().orElse(null),
        fighter.combat().kills(),
        fighter.combat().deaths(),
        fighter.earned().crystals(),
        fighter.earned().vaults(),
        fighter.earned().survivalXp(),
        survival ? (long) fighter.earned().emeralds() : null,
        survival ? survival(fighter) : null);
  }
}
