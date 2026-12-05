package com.shepherdjerred.thestorm.rwfbots;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.rwf.app.BotBondView;
import com.shepherdjerred.thestorm.rwf.app.CombatModifiers;
import com.shepherdjerred.thestorm.rwf.domain.combat.AttackType;
import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchSnapshot;
import com.shepherdjerred.thestorm.rwf.domain.match.Outcome;
import com.shepherdjerred.thestorm.rwfbots.adapter.db.JooqBondStore;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondLevel;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondMemory;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondMilestone;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondRecord;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.bukkit.Location;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * End-to-end MockBukkit integration tests for durable human-bot bonding: live stand & save
 * tracking, {@link CombatModifiers} & lever boosts, {@link BotBondView} dossier queries, SQLite
 * persistence, {@link PlayerResetRegistry} cleanup, and the managed bonding flag kill switch.
 */
final class BondingIntegrationTest {

  @TempDir Path directory;
  private @Nullable RwfBotsHarness running;

  @AfterEach
  void stop() {
    if (running != null) {
      running.close();
    }
  }

  private RwfBotsHarness harness() {
    return requireNonNull(running);
  }

  @Test
  void sustainedStandPersistsBondMemoryAndPlayerResetClearsIt() throws Exception {
    var runDir = Files.createDirectory(directory.resolve("stand"));
    running = RwfBotsHarness.start(runDir);
    var harness = harness();
    var alice = harness.player("Alice");
    var bots = joinLobby(alice, 5);

    var allyBot = bots.getFirst();
    var enemies = bots.subList(1, 5);
    goLiveWithStand(alice, allyBot, enemies);

    // Tick at least 10 ticks so BondRuntime samples positions and registers proximity.
    harness.ticks(10);

    // Alice and allyBot hold off all 4 enemy bots while standing side-by-side.
    for (var enemy : enemies) {
      harness.match.fire(
          new MatchEvent.Died(
              enemy, Optional.of(allyBot), AttackType.MELEE, harness.clock.instant()),
          List.of());
    }

    // End the match with Blue winning so bonds settle and persist.
    harness.match.phase(MatchSnapshot.PhaseKind.ENDED);
    harness.match.outcome(new Outcome.Winner(TeamColor.BLUE));
    harness.match.fireTick();

    var view = harness.services.require(BotBondView.class);
    var bonds = view.bondsOf(alice.getUniqueId(), 10);
    assertThat(bonds).isNotEmpty();
    var allySummary =
        bonds.stream()
            .filter(summary -> summary.personalityId().equals(allyBot.personalityId()))
            .findFirst();
    assertThat(allySummary).isPresent();
    assertThat(allySummary.orElseThrow().level()).isGreaterThanOrEqualTo(1);
    assertThat(allySummary.orElseThrow().bestStandKills()).isGreaterThanOrEqualTo(4);
    assertThat(allySummary.orElseThrow().milestones()).contains("Held the Line");
    assertThat(allySummary.orElseThrow().headlineMemory()).isPresent();

    var detail = view.detail(alice.getUniqueId(), allySummary.orElseThrow().displayName());
    assertThat(detail).isPresent();
    assertThat(detail.orElseThrow().memories()).isNotEmpty();
    assertThat(view.bondedBotNames(alice.getUniqueId()))
        .contains(allySummary.orElseThrow().displayName());

    // Confirm SQLite persistence.
    var stored = new JooqBondStore(harness.database).loadAll().join();
    assertThat(stored)
        .anySatisfy(record -> {
          assertThat(record.playerUuid()).isEqualTo(alice.getUniqueId());
          assertThat(record.personalityId()).isEqualTo(allyBot.personalityId());
          assertThat(record.bestStandKills()).isGreaterThanOrEqualTo(4);
        });

    // Confirm PlayerResetRegistry deletes both SQLite rows and cached BotBondView entries.
    var reset = harness.services.require(PlayerResetRegistry.class);
    reset.stateless("core");
    reset.complete(Set.of("rwfbots"));
    reset.reset(alice.getUniqueId()).join();
    harness.server.getScheduler().performOneTick();

    assertThat(view.bondsOf(alice.getUniqueId(), 10)).isEmpty();
    assertThat(new JooqBondStore(harness.database).loadAll().join())
        .noneMatch(record -> record.playerUuid().equals(alice.getUniqueId()));
  }

  @Test
  void swornShieldProximityActivatesCombatModifiersLeverBoostAndHonorsFlagKillSwitch()
      throws Exception {
    var run1 = Files.createDirectory(directory.resolve("run1"));
    var run2 = Files.createDirectory(directory.resolve("run2"));
    running = RwfBotsHarness.start(run1);
    var harness = harness();
    var alice = harness.player("Alice");
    var bots = joinLobby(alice, 2);
    var allyBot = bots.getFirst();
    var enemyBot = bots.get(1);

    // Seed a Sworn Shield (Lv 4) bond in SQLite, close run1, and copy the DB into run2 so
    // BondCache loads it fresh on enable.
    var now = harness.clock.instant();
    var sworn =
        new BondRecord(
            alice.getUniqueId(),
            allyBot.personalityId(),
            BondLevel.SWORN_SHIELD,
            600,
            12,
            8,
            1,
            30,
            10,
            5,
            4,
            2,
            Set.of(
                BondMilestone.FIRST_FIGHT,
                BondMilestone.HELD_THE_LINE,
                BondMilestone.WATCH_YOUR_BACK,
                BondMilestone.OBJECTIVE_PARTNER,
                BondMilestone.HOLD_SEVEN,
                BondMilestone.STAND_OF_TEN),
            List.of(
                new BondMemory(
                    BondMemory.idFor(
                        alice.getUniqueId(),
                        allyBot.personalityId(),
                        BondMemory.Kind.LAST_STAND,
                        "synthetic"),
                    alice.getUniqueId(),
                    allyBot.personalityId(),
                    BondMemory.Kind.LAST_STAND,
                    BondMemory.salienceOf(BondMemory.Kind.LAST_STAND, 10, "NONE"),
                    "synthetic",
                    10,
                    "NONE",
                    now)),
            now,
            now);
    new JooqBondStore(harness.database).save(List.of(sworn)).join();
    harness.close();
    running = null;
    for (var suffix : List.of("", "-wal", "-shm")) {
      var source = run1.resolve("t.db" + suffix);
      if (Files.exists(source)) {
        Files.copy(source, run2.resolve("t.db" + suffix));
      }
    }

    // Restart over run2 with a 1s bonding flag refresh interval so the kill-switch test runs fast.
    // With 4 slots (min(2, 4/4) == 1 returning slot), the sole bonded personality is guaranteed
    // to be drafted back into Alice's lobby.
    running =
        RwfBotsHarness.start(
            run2,
            yaml ->
                yaml.replace(
                    "bonding:\n  enabled: true\n  flagRefreshSeconds: 30",
                    "bonding:\n  enabled: true\n  flagRefreshSeconds: 1"),
            ignored -> {});
    var reloaded = harness();
    assertThat(new JooqBondStore(reloaded.database).loadAll().join()).hasSize(1);
    var bondView = reloaded.services.require(BotBondView.class);
    var deadline = System.nanoTime() + java.time.Duration.ofSeconds(5).toNanos();
    while (bondView.bondsOf(alice.getUniqueId(), 5).isEmpty() && System.nanoTime() < deadline) {
      reloaded.tick();
      Thread.onSpinWait();
    }
    assertThat(bondView.bondsOf(alice.getUniqueId(), 5)).hasSize(1);

    var aliceAgain = reloaded.player("Alice", alice.getUniqueId());
    var botsAgain = joinLobby(aliceAgain, 4);
    var modifiers = reloaded.services.require(CombatModifiers.class);

    var bonded =
        botsAgain.stream()
            .filter(bot -> bot.personalityId().equals(allyBot.personalityId()))
            .findFirst();
    assertThat(bonded).isPresent();
    var enemiesAgain = botsAgain.stream().filter(bot -> !bot.equals(bonded.orElseThrow())).toList();
    goLiveWithStand(aliceAgain, bonded.orElseThrow(), enemiesAgain);
    reloaded.ticks(10);

    assertThat(modifiers.incomingDamageMultiplier(aliceAgain.getUniqueId()))
        .isCloseTo(0.92, within(1e-9));
    assertThat(modifiers.bonusFuseSeconds(aliceAgain.getUniqueId(), "bomb-a")).isEqualTo(1);
    assertThat(reloaded.paper().bonds().debugLines()).isNotEmpty();

    var baseLevers =
        reloaded.paper().roster().bot(bonded.orElseThrow().uuid()).orElseThrow().drafted().levers();
    var boosted = reloaded.paper().bonds().effectiveLevers(bonded.orElseThrow().uuid(), baseLevers);
    assertThat(boosted.reactionMs()).isLessThanOrEqualTo(baseLevers.reactionMs());

    // Flip the managed bonding flag off and advance past the 1s flag refresh period.
    reloaded.bondingFlag.set(false);
    reloaded.ticks(25);
    assertThat(modifiers.incomingDamageMultiplier(aliceAgain.getUniqueId())).isEqualTo(1.0);
    assertThat(modifiers.bonusFuseSeconds(aliceAgain.getUniqueId(), "bomb-a")).isZero();
    assertThat(enemyBot.personalityId()).isNotBlank();
  }

  private List<CombatantId.Bot> joinLobby(PlayerMock alice, int slots) {
    var harness = harness();
    harness.match.fireJoin(new CombatantId.Human(alice.getUniqueId()), alice.getName());
    harness.match.fireMapChosen();
    var bots = harness.roster().fill(FakeMatch.MATCH_ID, slots);
    for (var bot : bots) {
      harness.roster().spawn(bot, new Location(harness.world, 16.5, 1, 16.5));
      var entity = harness.roster().entity(bot).orElseThrow();
      harness.match.fireJoin(bot, entity.getName());
    }
    return bots;
  }

  private void goLiveWithStand(
      PlayerMock alice, CombatantId.Bot allyBot, List<CombatantId.Bot> enemies) {
    var harness = harness();
    harness.match.fighting(alice.getUniqueId(), TeamColor.BLUE, "trooper");
    alice.teleport(new Location(harness.world, 20.5, 1, 20.5));
    harness.match.fighting(allyBot.uuid(), TeamColor.BLUE, "trooper");
    harness
        .roster()
        .entity(allyBot)
        .orElseThrow()
        .teleport(new Location(harness.world, 22.5, 1, 20.5));
    for (var enemy : enemies) {
      harness.match.fighting(enemy.uuid(), TeamColor.RED, "trooper");
      harness
          .roster()
          .entity(enemy)
          .orElseThrow()
          .teleport(new Location(harness.world, 25.5, 1, 20.5));
    }
    harness.match.phase(MatchSnapshot.PhaseKind.LIVE);
    harness.match.fireTick();
  }
}
