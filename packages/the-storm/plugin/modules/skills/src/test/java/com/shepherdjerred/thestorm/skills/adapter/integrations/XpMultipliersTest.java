package com.shepherdjerred.thestorm.skills.adapter.integrations;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.mobs.app.BeginnerStatus;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.XpBoostRegistry;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillsConfig;
import com.shepherdjerred.thestorm.towns.app.LandRead;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Zombie;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Tests cross-module XP multiplier calculation and UI breakdown factors. */
final class XpMultipliersTest {

  @TempDir Path directory;

  private IntegrationsTestHarness harness;

  @BeforeEach
  void start() {
    harness = new IntegrationsTestHarness(directory);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  @Test
  void defaultsToUnityWhenNoUpstreamModulesArePresent() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var multipliers =
        new XpMultipliers(
            SkillsConfig.defaults().multipliers(),
            harness.runtime,
            new XpMultipliers.Ports(
                Optional.empty(),
                Optional.empty(),
                Optional.empty(),
                Optional.empty(),
                Optional.empty()),
            new XpBoostRegistry());

    var breakdown = multipliers.preview(alice, Skill.MINING);

    assertThat(breakdown.total()).isCloseTo(1.0, within(0.0001));
    assertThat(breakdown.bonuses()).isEmpty();
    assertThat(breakdown.multipliers()).isEmpty();
  }

  @Test
  void combinesMobLevelWildernessTrackSynergyBeginnerAndArenaThrottle() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var zombie = world.spawn(new Location(world, 2, 5, 2), Zombie.class);

    MobLevels mobLevels =
        new MobLevels() {
          @Override
          public OptionalInt levelOf(Entity entity) {
            return entity.equals(zombie) ? OptionalInt.of(4) : OptionalInt.empty();
          }

          @Override
          public void strip(LivingEntity mob) {}
        };
    LandRead landRead = (_, _, _, _) -> true;
    TrackLevels trackLevels =
        new TrackLevels() {
          @Override
          public int level(Player player, Track track) {
            return track == Track.MECHANIC ? 3 : 0;
          }

          @Override
          public boolean isLoaded(UUID player) {
            return true;
          }
        };
    BeginnerStatus beginnerStatus =
        new BeginnerStatus() {
          @Override
          public CompletableFuture<Status> status(UUID player) {
            return CompletableFuture.completedFuture(activeBeginner());
          }

          @Override
          public Optional<Status> current(UUID player) {
            return Optional.of(activeBeginner());
          }
        };
    var inArena = new boolean[] {false};
    ArenaPresence arenaPresence =
        new ArenaPresence() {
          @Override
          public Optional<String> arenaOf(UUID player) {
            return inArena[0] ? Optional.of("colosseum") : Optional.empty();
          }

          @Override
          public boolean isGameRunningAt(Location location) {
            return inArena[0];
          }

          @Override
          public int activeArenaCount() {
            return inArena[0] ? 1 : 0;
          }
        };

    var multipliers =
        new XpMultipliers(
            SkillsConfig.defaults().multipliers(),
            harness.runtime,
            new XpMultipliers.Ports(
                Optional.of(mobLevels),
                Optional.of(landRead),
                Optional.of(trackLevels),
                Optional.of(beginnerStatus),
                Optional.of(arenaPresence)),
            new XpBoostRegistry());

    // Mining: 1.0 + 0.15 (wilderness) + 3*0.04 (track) + 0.25 (beginner < 50) = 1.52
    var miningBreakdown = multipliers.preview(alice, Skill.MINING);
    assertThat(miningBreakdown.total()).isCloseTo(1.52, within(0.0001));
    assertThat(miningBreakdown.bonuses())
        .containsKeys("wilderness", "track_synergy", "beginner")
        .doesNotContainKey("mob_level");
    assertThat(miningBreakdown.multipliers()).isEmpty();

    // Once skill reaches Lv 50, beginner bonus drops off: 1.0 + 0.15 + 0.12 = 1.27
    harness.setLevel(alice, Skill.MINING, 50);
    var highLevelBreakdown = multipliers.preview(alice, Skill.MINING);
    assertThat(highLevelBreakdown.total()).isCloseTo(1.27, within(0.0001));
    assertThat(highLevelBreakdown.bonuses()).doesNotContainKey("beginner");

    // Combat against Lv 4 mob in wilderness (Swords Lv 0 -> beginner applies):
    // 1.0 + 4*0.15 (mob) + 0.15 (wilderness) + 0.25 (beginner) = 2.00
    var combatCtx = SkillRuntime.XpContext.combat(Skill.SWORDS, zombie, "mob_kill");
    var combatBreakdown = multipliers.breakdown(alice, combatCtx);
    assertThat(combatBreakdown.total()).isCloseTo(2.00, within(0.0001));
    assertThat(combatBreakdown.bonuses()).containsKeys("mob_level", "wilderness", "beginner");

    // Inside Mob Arena: 2.00 * 0.25 = 0.50
    inArena[0] = true;
    var arenaBreakdown = multipliers.breakdown(alice, combatCtx);
    assertThat(arenaBreakdown.total()).isCloseTo(0.50, within(0.0001));
    assertThat(arenaBreakdown.multipliers()).containsEntry("arena", 0.25);
  }

  @Test
  void registeredBoostsMultiplyOnlyTheAwardsTheyApplyTo() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var bob = harness.playerIn(world, "Bob");
    var boosts = new XpBoostRegistry();
    var multipliers =
        new XpMultipliers(
            SkillsConfig.defaults().multipliers(),
            harness.runtime,
            new XpMultipliers.Ports(
                Optional.empty(),
                Optional.empty(),
                Optional.empty(),
                Optional.empty(),
                Optional.empty()),
            boosts);
    var running = new boolean[] {true};
    boosts.register("winter-vigil", 1.5, award -> running[0]);
    boosts.register(
        "alice-mining",
        2.0,
        award -> award.player().equals(alice.getUniqueId()) && award.skillId().equals("mining"));

    var mining = multipliers.preview(alice, Skill.MINING);
    assertThat(mining.total()).isCloseTo(3.0, within(0.0001));
    assertThat(mining.multipliers())
        .containsEntry("winter-vigil", 1.5)
        .containsEntry("alice-mining", 2.0);
    assertThat(multipliers.preview(bob, Skill.MINING).total()).isCloseTo(1.5, within(0.0001));
    assertThat(multipliers.preview(alice, Skill.FISHING).multipliers())
        .containsOnlyKeys("winter-vigil");

    running[0] = false;
    assertThat(multipliers.preview(bob, Skill.MINING).total()).isCloseTo(1.0, within(0.0001));
    boosts.unregister("alice-mining");
    assertThat(multipliers.preview(alice, Skill.MINING).multipliers()).isEmpty();
  }

  private static BeginnerStatus.Status activeBeginner() {
    return beginnerAt(Duration.ofMinutes(10), 0);
  }

  /** A beginner on a 1-hour calm, 4-hour allowance whose ramp has reached {@code progress}. */
  private static BeginnerStatus.Status beginnerAt(Duration active, double progress) {
    return new BeginnerStatus.Status(
        true, active, Duration.ofHours(1), Duration.ofHours(4), 0.1, progress, 3);
  }

  @Test
  void theBeginnerBonusTapersWithTheRampAndEndsWithTheAllowance() {
    var alice = harness.playerIn(harness.server.getWorld("world"), "Alice");
    var status = new AtomicReference<>(activeBeginner());
    BeginnerStatus beginnerStatus =
        new BeginnerStatus() {
          @Override
          public CompletableFuture<Status> status(UUID player) {
            return CompletableFuture.completedFuture(status.get());
          }

          @Override
          public Optional<Status> current(UUID player) {
            return Optional.of(status.get());
          }
        };
    var multipliers =
        new XpMultipliers(
            SkillsConfig.defaults().multipliers(),
            harness.runtime,
            new XpMultipliers.Ports(
                Optional.empty(),
                Optional.empty(),
                Optional.empty(),
                Optional.of(beginnerStatus),
                Optional.empty()));

    assertThat(multipliers.preview(alice, Skill.MINING).factors()).containsEntry("beginner", 0.25);
    status.set(beginnerAt(Duration.ofMinutes(150), 0.5));
    assertThat(multipliers.preview(alice, Skill.MINING).factors().get("beginner"))
        .isCloseTo(0.125, within(0.0001));
    status.set(beginnerAt(Duration.ofMinutes(225), 0.84375));
    assertThat(multipliers.preview(alice, Skill.MINING).factors().get("beginner"))
        .isCloseTo(0.0390625, within(0.0001));
    status.set(beginnerAt(Duration.ofHours(4), 1));
    assertThat(multipliers.preview(alice, Skill.MINING).factors()).doesNotContainKey("beginner");
    assertThat(multipliers.preview(alice, Skill.MINING).total()).isCloseTo(1.0, within(0.0001));
  }
}
