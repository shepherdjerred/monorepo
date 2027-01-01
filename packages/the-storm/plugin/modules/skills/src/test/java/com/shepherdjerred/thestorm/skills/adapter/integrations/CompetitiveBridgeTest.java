package com.shepherdjerred.thestorm.skills.adapter.integrations;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.XpBoostRegistry;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillsConfig;
import com.shepherdjerred.thestorm.snd.app.SndCareers;
import com.shepherdjerred.thestorm.snd.app.store.MatchStats;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Player;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Tests Mob Arena 25% XP/perk allowance vs. outside-arena, PvP, and sealed RWF isolation. */
final class CompetitiveBridgeTest {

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
  void mobArenaAllowsArenaMobXpAt25PercentAndBlocksOutsideArenaPvpAndSealedRwf() {
    var world = harness.server.getWorld("world");
    var rwfWorld = harness.server.addSimpleWorld("rwf_match");
    harness.sealed.seal(rwfWorld);

    var alice = harness.playerIn(world, "Alice");
    var bob = harness.playerIn(world, "Bob");
    harness.setLevel(alice, Skill.SWORDS, 500);
    harness.setLevel(alice, Skill.MINING, 500);
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_SWORD));

    var inArena = new boolean[] {false};
    ArenaPresence presence =
        new ArenaPresence() {
          @Override
          public Optional<String> arenaOf(UUID player) {
            return inArena[0] && player.equals(alice.getUniqueId())
                ? Optional.of("colosseum")
                : Optional.empty();
          }

          @Override
          public boolean activeFighter(UUID player) {
            return arenaOf(player).isPresent();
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
    var rwfCareers = new SndCareers();

    var multipliers =
        new XpMultipliers(
            SkillsConfig.defaults().multipliers(),
            harness.runtime,
            new XpMultipliers.Ports(
                Optional.empty(),
                Optional.empty(),
                Optional.empty(),
                Optional.empty(),
                Optional.of(presence)),
            new XpBoostRegistry());
    harness.runtime.addXpMultiplier(multipliers);
    new CompetitiveBridge(
        harness.runtime,
        new CompetitiveBridge.Ports(
            Optional.of(presence), Optional.empty(), Optional.of(rwfCareers)));

    // 1. Outside Mob Arena: an arena_entity mob awards zero XP
    var outsideArenaMob = spawnArenaZombie(world);
    killMob(alice, outsideArenaMob);
    harness.server.getScheduler().performTicks(1);
    assertThat(harness.levels.awards).isEmpty();

    // 2. Inside Mob Arena: arena_entity mob awards 25% combat XP (hostile base 16 * 0.25 = 4)
    harness
        .sealed
        .sessions()
        .register(
            com.shepherdjerred.thestorm.core.snapshot.PlayerSessions.Mode.ARENA,
            id -> id.equals(alice.getUniqueId()));
    assertThat(harness.runtime.survival(alice)).isFalse();
    inArena[0] = true;
    var insideArenaMob = spawnArenaZombie(world);
    killMob(alice, insideArenaMob);
    harness.server.getScheduler().performTicks(1);
    assertThat(harness.levels.awards).containsExactly("Alice:SWORDS:4");

    // 3. Inside Mob Arena: combat & acrobatics abilities can arm, gathering abilities cannot
    assertThat(harness.abilities.arm(alice, Skill.SWORDS)).isTrue();
    assertThat(harness.abilities.arm(alice, Skill.MINING)).isFalse();

    // 4. Inside Mob Arena: non-combat XP (Mining) is blocked by ActivityGuard
    harness.levels.awards.clear();
    harness.runtime.award(
        alice, Skill.MINING, 100, SkillRuntime.XpContext.of(Skill.MINING, "block_break"));
    harness.server.getScheduler().performTicks(1);
    assertThat(harness.levels.awards).isEmpty();

    // 5. PvP remains strictly excluded even inside Mob Arena
    double bobHealth = bob.getHealth();
    bob.damage(6.0, alice);
    assertThat(bob.getHealth()).isEqualTo(bobHealth - 6.0);
    assertThat(harness.levels.awards).isEmpty();

    // 6. RWF sealed world blocks in-match XP/perks even if arenaPresence returned true
    alice.teleport(new Location(rwfWorld, 0.5, 5, 0.5));
    assertThat(harness.runtime.inArena(alice)).isFalse();
    assertThat(harness.runtime.survival(alice)).isFalse();
    harness.runtime.award(alice, Skill.SWORDS, 100, SkillRuntime.XpContext.of(Skill.SWORDS, "rwf"));
    harness.server.getScheduler().performTicks(1);
    assertThat(harness.levels.awards).isEmpty();

    // 7. SndCareers.Settled grants modest post-match survival XP trickle (skips AFK / NONE)
    rwfCareers.settled(
        new MatchStats(
            new MatchStats.Details(
                1L, Duration.ofMinutes(5), "LAST_TEAM_STANDING", Optional.empty(), "hash"),
            List.of(
                playerLine(alice.getUniqueId(), "Alice", MatchStats.Result.WIN, false),
                playerLine(bob.getUniqueId(), "Bob", MatchStats.Result.LOSS, true)),
            List.of()));
    harness.server.getScheduler().performTicks(1);
    assertThat(harness.levels.awards)
        .containsExactly(
            "Alice:ACROBATICS:"
                + (CompetitiveBridge.RWF_PARTICIPATION_XP + CompetitiveBridge.RWF_WIN_BONUS_XP));
  }

  private void killMob(Player killer, Zombie mob) {
    mob.setKiller(killer);
    var source =
        DamageSource.builder(DamageType.PLAYER_ATTACK)
            .withCausingEntity(killer)
            .withDirectEntity(killer)
            .build();
    ((org.mockbukkit.mockbukkit.entity.LivingEntityMock) mob).simulateDamage(5.0, source);
    harness
        .server
        .getPluginManager()
        .callEvent(new EntityDeathEvent(mob, source, new ArrayList<>(), 0));
  }

  private static Zombie spawnArenaZombie(org.bukkit.World world) {
    return world.spawn(
        new Location(world, 2, 5, 2),
        Zombie.class,
        CreatureSpawnEvent.SpawnReason.CUSTOM,
        mob ->
            mob.getPersistentDataContainer()
                .set(
                    new NamespacedKey("thestorm", "arena_entity"),
                    PersistentDataType.BYTE,
                    (byte) 1));
  }

  private static MatchStats.PlayerLine playerLine(
      UUID player, String name, MatchStats.Result result, boolean afk) {
    return new MatchStats.PlayerLine(
        player,
        name,
        "trooper",
        result,
        2,
        1,
        0,
        false,
        0,
        20.0,
        5.0,
        0,
        0,
        0,
        1,
        0,
        0,
        0,
        Duration.ofMinutes(4),
        100.0,
        0,
        afk);
  }
}
