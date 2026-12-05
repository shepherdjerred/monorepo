package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.rwfbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.rwfbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.rwfbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.rwfbots.domain.world.Kit;
import com.shepherdjerred.thestorm.rwfbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.rwfbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.rwfbots.domain.world.Quiver;
import com.shepherdjerred.thestorm.rwfbots.domain.world.TeamId;
import com.shepherdjerred.thestorm.rwfbots.domain.world.TraversalState;
import com.shepherdjerred.thestorm.rwfbots.domain.world.WorldSnapshot;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * Covers the full {@link BondTracker} state machine: proximity aura, 10-enemy sustained stand,
 * stand sealing on death, clutch save at <= 6 HP, co-objective, clutch win, and rival duels.
 */
final class BondTrackerTest {

  private static final TeamId RED = new TeamId("red");
  private static final TeamId BLUE = new TeamId("blue");
  private static final UUID HUMAN = UUID.fromString("00000000-0000-0000-0000-000000000010");
  private static final UUID BOT = UUID.fromString("00000000-0000-0000-0000-000000000020");
  private static final UUID ENEMY_BASE = UUID.fromString("00000000-0000-0000-0000-000000000100");
  private static final Instant T0 = Instant.parse("2026-10-03T12:00:00Z");

  @Test
  void sustainedTenEnemyStandEmitsMilestonesSharedKillsAndClutchWin() {
    var enemies = enemyIds(10);
    var teams = new HashMap<UUID, TeamId>();
    teams.put(HUMAN, RED);
    teams.put(BOT, RED);
    for (var enemy : enemies) {
      teams.put(enemy, BLUE);
    }
    var bond = bondAtLevel(HUMAN, "ash", BondLevel.SWORN_SHIELD);
    var tracker =
        new BondTracker(
            new BondTracker.Setup(
                "castle",
                BondSettings.DEFAULT,
                Map.of(BOT, "ash"),
                teams,
                Map.of(new BondTracker.PairKey(HUMAN, "ash"), bond),
                0L));

    var tickEvents =
        tracker.onTick(
            snapshot(
                10L, List.of(view(0, RED, new Vec3(0, 0, 0)), view(1, RED, new Vec3(4, 0, 0)))),
            Map.of(new CombatantId(0), HUMAN, new CombatantId(1), BOT));
    assertThat(tickEvents)
        .containsExactly(
            new BondLiveEvent.AuraChanged(HUMAN, BOT, "ash", BondLevel.SWORN_SHIELD, true));
    assertThat(tracker.activeAura(HUMAN)).isPresent();
    assertThat(tracker.activeFuseBonus(HUMAN)).isEqualTo(1);
    assertThat(tracker.coWorkingBomb(HUMAN, "red-a")).isTrue();

    var milestones = new ArrayList<Integer>();
    var sharedBurstCount = 0;
    for (var i = 0; i < enemies.size(); i++) {
      var killer = (i % 2 == 0) ? HUMAN : BOT;
      var events =
          tracker.onDied(enemies.get(i), Optional.of(killer), 20L + i * 20L, T0.plusSeconds(i));
      for (var event : events) {
        if (event instanceof BondLiveEvent.StandMilestone stand) {
          milestones.add(stand.enemyCount());
        } else if (event instanceof BondLiveEvent.SharedKill) {
          sharedBurstCount++;
        }
      }
    }

    assertThat(milestones).containsExactly(4, 7, 10);
    assertThat(sharedBurstCount).isEqualTo(10);
    assertThat(tracker.activeStandKills()).containsEntry(HUMAN, 10).containsEntry(BOT, 10);

    var deltas = tracker.finish(Optional.of(RED), T0.plusSeconds(120));
    assertThat(deltas).hasSize(1);
    var delta = deltas.getFirst();
    assertThat(delta.sameTeam()).isTrue();
    assertThat(delta.wonMatch()).isTrue();
    assertThat(delta.sharedKills()).isEqualTo(10);
    assertThat(delta.bestStandKills()).isEqualTo(10);
    assertThat(delta.clutchWin()).isTrue();
    assertThat(delta.memories())
        .extracting(BondMemory::kind)
        .contains(BondMemory.Kind.LAST_STAND, BondMemory.Kind.CLUTCH_WIN);
    assertThat(delta.memories().getFirst().detailCount()).isEqualTo(10);
  }

  @Test
  void partnerDeathSealsActiveStandAndClearsProximityAura() {
    var enemies = enemyIds(5);
    var teams = new HashMap<UUID, TeamId>();
    teams.put(HUMAN, RED);
    teams.put(BOT, RED);
    for (var enemy : enemies) {
      teams.put(enemy, BLUE);
    }
    var tracker =
        new BondTracker(
            new BondTracker.Setup(
                "castle",
                BondSettings.DEFAULT,
                Map.of(BOT, "ash"),
                teams,
                Map.of(
                    new BondTracker.PairKey(HUMAN, "ash"),
                    bondAtLevel(HUMAN, "ash", BondLevel.SQUADMATE)),
                0L));
    tracker.onTick(
        snapshot(1L, List.of(view(0, RED, new Vec3(0, 0, 0)), view(1, RED, new Vec3(3, 0, 0)))),
        Map.of(new CombatantId(0), HUMAN, new CombatantId(1), BOT));

    for (var i = 0; i < 4; i++) {
      tracker.onDied(enemies.get(i), Optional.of(HUMAN), 10L + i * 10L, T0.plusSeconds(i));
    }
    assertThat(tracker.activeStandKills()).containsEntry(HUMAN, 4);

    var deathEvents = tracker.onDied(BOT, Optional.of(enemies.get(4)), 60L, T0.plusSeconds(10));
    assertThat(deathEvents)
        .containsExactly(
            new BondLiveEvent.AuraChanged(HUMAN, BOT, "ash", BondLevel.SQUADMATE, false));
    assertThat(tracker.activeAura(HUMAN)).isEmpty();
    assertThat(tracker.activeStandKills()).isEmpty();

    var delta = tracker.finish(Optional.of(RED), T0.plusSeconds(20)).getFirst();
    assertThat(delta.bestStandKills()).isEqualTo(4);
    assertThat(delta.clutchWin()).isFalse();
  }

  @Test
  void clutchSaveTriggersWhenAttackerKilledWithinWindowAndHealthAtOrBelowThreshold() {
    var attacker = enemyIds(1).getFirst();
    var tracker =
        new BondTracker(
            new BondTracker.Setup(
                "valley",
                BondSettings.DEFAULT,
                Map.of(BOT, "ember"),
                Map.of(HUMAN, RED, BOT, RED, attacker, BLUE),
                Map.of(
                    new BondTracker.PairKey(HUMAN, "ember"),
                    bondAtLevel(HUMAN, "ember", BondLevel.BATTLE_BUDDY)),
                0L));
    tracker.onTick(
        snapshot(
            10L,
            List.of(
                view(0, RED, new Vec3(0, 0, 0)),
                view(1, RED, new Vec3(8, 0, 0)),
                view(2, BLUE, new Vec3(2, 0, 0)))),
        Map.of(new CombatantId(0), HUMAN, new CombatantId(1), BOT, new CombatantId(2), attacker));

    tracker.onDamaged(HUMAN, Optional.of(attacker), 5.0, 20L);
    var events = tracker.onDied(attacker, Optional.of(BOT), 40L, T0.plusSeconds(5));

    assertThat(events)
        .filteredOn(BondLiveEvent.ClutchSave.class::isInstance)
        .map(BondLiveEvent.ClutchSave.class::cast)
        .singleElement()
        .satisfies(save -> {
          assertThat(save.botSavedHuman()).isTrue();
          assertThat(save.saver()).isEqualTo(BOT);
          assertThat(save.saved()).isEqualTo(HUMAN);
          assertThat(save.remainingHp()).isEqualTo(5.0);
        });

    var delta = tracker.finish(Optional.of(RED), T0.plusSeconds(30)).getFirst();
    assertThat(delta.clutchSaves()).isEqualTo(1);
    assertThat(delta.memories()).extracting(BondMemory::kind).contains(BondMemory.Kind.CLUTCH_SAVE);
  }

  @Test
  void coObjectiveCreditsContributorsAndNearbyPartner() {
    var tracker =
        new BondTracker(
            new BondTracker.Setup(
                "valley",
                BondSettings.DEFAULT,
                Map.of(BOT, "ember"),
                Map.of(HUMAN, RED, BOT, RED),
                Map.of(),
                0L));
    tracker.onTick(
        snapshot(5L, List.of(view(0, RED, new Vec3(0, 0, 0)), view(1, RED, new Vec3(6, 0, 0)))),
        Map.of(new CombatantId(0), HUMAN, new CombatantId(1), BOT));

    var events =
        tracker.onObjective(
            new BondTracker.ObjectiveWork(HUMAN, "nuke-1", true, true, Set.of(HUMAN)),
            10L,
            T0.plusSeconds(3));
    assertThat(events)
        .containsExactly(new BondLiveEvent.CoObjective(HUMAN, BOT, "ember", "nuke-1", true, true));

    var delta = tracker.finish(Optional.of(RED), T0.plusSeconds(10)).getFirst();
    assertThat(delta.coObjectives()).isEqualTo(1);
    assertThat(delta.memories())
        .singleElement()
        .satisfies(memory -> {
          assertThat(memory.kind()).isEqualTo(BondMemory.Kind.CO_PLANT);
          assertThat(memory.roleTag()).isEqualTo("NUKE");
          assertThat(memory.salience()).isEqualTo(150);
        });
  }

  @Test
  void rivalDuelEmitsRivalKillForBondedOppositeTeamPair() {
    var tracker =
        new BondTracker(
            new BondTracker.Setup(
                "fjords",
                BondSettings.DEFAULT,
                Map.of(BOT, "ash"),
                Map.of(HUMAN, RED, BOT, BLUE),
                Map.of(
                    new BondTracker.PairKey(HUMAN, "ash"),
                    bondAtLevel(HUMAN, "ash", BondLevel.FAMILIAR)),
                0L));

    var events = tracker.onDied(HUMAN, Optional.of(BOT), 50L, T0.plusSeconds(10));
    assertThat(events)
        .singleElement()
        .isInstanceOfSatisfying(
            BondLiveEvent.RivalKill.class,
            rival -> {
              assertThat(rival.botKilledHuman()).isTrue();
              assertThat(rival.bondLevel()).isEqualTo(BondLevel.FAMILIAR);
              assertThat(rival.memory()).isPresent();
            });

    var delta = tracker.finish(Optional.of(BLUE), T0.plusSeconds(30)).getFirst();
    assertThat(delta.sameTeam()).isFalse();
    assertThat(delta.rivalKills()).isEqualTo(1);
    assertThat(delta.earnedPoints()).isGreaterThan(0);
  }

  @Test
  void proximityAuraLeavesWhenPartnersSeparateBeyondRadius() {
    var tracker =
        new BondTracker(
            new BondTracker.Setup(
                "castle",
                BondSettings.DEFAULT,
                Map.of(BOT, "ash"),
                Map.of(HUMAN, RED, BOT, RED),
                Map.of(
                    new BondTracker.PairKey(HUMAN, "ash"),
                    bondAtLevel(HUMAN, "ash", BondLevel.BATTLE_BUDDY)),
                0L));
    var map = Map.of(new CombatantId(0), HUMAN, new CombatantId(1), BOT);

    var entered =
        tracker.onTick(
            snapshot(1L, List.of(view(0, RED, new Vec3(0, 0, 0)), view(1, RED, new Vec3(5, 0, 0)))),
            map);
    assertThat(entered)
        .containsExactly(
            new BondLiveEvent.AuraChanged(HUMAN, BOT, "ash", BondLevel.BATTLE_BUDDY, true));
    assertThat(tracker.activeAura(BOT)).isPresent();

    var left =
        tracker.onTick(
            snapshot(
                2L, List.of(view(0, RED, new Vec3(0, 0, 0)), view(1, RED, new Vec3(25, 0, 0)))),
            map);
    assertThat(left)
        .containsExactly(
            new BondLiveEvent.AuraChanged(HUMAN, BOT, "ash", BondLevel.BATTLE_BUDDY, false));
    assertThat(tracker.activeAura(BOT)).isEmpty();
  }

  private static List<UUID> enemyIds(int count) {
    var list = new ArrayList<UUID>(count);
    for (var i = 0; i < count; i++) {
      list.add(
          new UUID(ENEMY_BASE.getMostSignificantBits(), ENEMY_BASE.getLeastSignificantBits() + i));
    }
    return List.copyOf(list);
  }

  private static BondRecord bondAtLevel(UUID human, String personalityId, BondLevel level) {
    return new BondRecord(
        human,
        personalityId,
        level,
        level.minPoints(),
        5,
        2,
        0,
        10,
        4,
        1,
        1,
        0,
        Set.of(BondMilestone.FIRST_FIGHT),
        List.of(),
        T0,
        T0);
  }

  private static CombatantView view(int id, TeamId team, Vec3 pos) {
    return new CombatantView(
        new CombatantId(id),
        team,
        false,
        Kit.TROOPER,
        true,
        pos,
        Vec3.ZERO,
        0,
        0,
        20,
        0,
        10,
        0,
        false,
        true,
        false,
        false,
        -1,
        TraversalState.UNMODIFIED,
        Quiver.ENDLESS,
        false,
        false,
        false);
  }

  private static WorldSnapshot snapshot(long tick, List<CombatantView> combatants) {
    return new WorldSnapshot(
        tick,
        MatchPhase.LIVE,
        combatants,
        List.of(),
        PoisonView.NONE,
        "castle",
        List.of(),
        List.of(),
        List.of(),
        List.of(),
        List.of());
  }
}
