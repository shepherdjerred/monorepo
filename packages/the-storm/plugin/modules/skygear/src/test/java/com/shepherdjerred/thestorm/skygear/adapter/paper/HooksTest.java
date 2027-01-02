package com.shepherdjerred.thestorm.skygear.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.flight.FlightChecks;
import com.shepherdjerred.thestorm.qol.app.CombatStatus;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import java.time.Duration;
import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** Who a grappling hook pulls, where to, and what it leaves behind. */
final class HooksTest {

  private final Harness harness = new Harness();
  private final PlayerMock player = harness.player("Climber");
  private final Set<UUID> fighting = new HashSet<>();
  private final Checks checks = new Checks();
  private final Hooks hooks = new Hooks(harness.runtime, new Fights(), checks);

  @BeforeEach
  void setUp() {
    harness.server.getPluginManager().registerEvents(hooks, harness.plugin);
    wallAhead(harness.world, 20);
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  /** Stands {@code player} on open ground with a wall {@code away} blocks to the south. */
  private void wallAhead(WorldMock world, int away) {
    player.teleport(new Location(world, 0.5, 100, 0.5, 0, 0));
    for (var y = 95; y < 106; y++) {
      world.getBlockAt(0, y, away).setType(Material.STONE);
    }
  }

  private boolean fallHurts() {
    var source = DamageSource.builder(DamageType.FALL).build();
    return !player.simulateDamage(6, source).isCancelled();
  }

  @Test
  void itPullsTowardsTheBlockAndRecharges() {
    hooks.use(player, GearKind.GRAPPLING_HOOK_2);
    hooks.tick();

    assertThat(hooks.pulling(player)).isTrue();
    assertThat(player.getVelocity().getZ()).isPositive();
    assertThat(player.getCooldown(GearItems.HOOK_COOLDOWN)).isEqualTo(6 * 20);

    hooks.stop();
    hooks.use(player, GearKind.GRAPPLING_HOOK_2);
    assertThat(hooks.pulling(player)).isFalse();
    harness.clock.advance(Duration.ofSeconds(6));
    hooks.use(player, GearKind.GRAPPLING_HOOK_2);
    assertThat(hooks.pulling(player)).isTrue();
  }

  @Test
  void aShortHookDoesNotReachAndIsNotSpent() {
    hooks.use(player, GearKind.GRAPPLING_HOOK_1);

    assertThat(hooks.pulling(player)).isFalse();
    assertThat(player.getCooldown(GearItems.HOOK_COOLDOWN)).isZero();
  }

  @Test
  void sneakingLetsGoAndTheLandingIsSoftOnce() {
    hooks.use(player, GearKind.GRAPPLING_HOOK_3);
    hooks.tick();
    player.setSneaking(true);
    hooks.tick();
    assertThat(hooks.pulling(player)).isFalse();
    assertThat(fallHurts()).isFalse();

    harness.clock.advance(Duration.ofSeconds(1));
    player.setOnGround(true);
    hooks.tick();

    assertThat(fallHurts()).isTrue();
    assertThat(checks.paused).isEmpty();
  }

  @Test
  void nobodyEscapesAFightWithIt() {
    fighting.add(player.getUniqueId());

    hooks.use(player, GearKind.GRAPPLING_HOOK_3);

    assertThat(hooks.pulling(player)).isFalse();
  }

  @Test
  void landYouMayNotBuildOnHoldsNoHookExceptALandmark() {
    player.teleport(new Location(harness.skylands, 0.5, 100, 1000.5, 0, 0));
    var block = harness.skylands.getBlockAt(0, 101, 1010);
    block.setType(Material.STONE);

    hooks.use(player, GearKind.GRAPPLING_HOOK_3);
    assertThat(hooks.pulling(player)).isFalse();

    harness.landmarks.add(block.getLocation());
    hooks.use(player, GearKind.GRAPPLING_HOOK_3);
    assertThat(hooks.pulling(player)).isTrue();
  }

  @Test
  void theRopeBreaksWhenItsUserEntersAnArenaOrLeaves() {
    hooks.use(player, GearKind.GRAPPLING_HOOK_3);
    harness.inArena.add(player.getUniqueId());
    hooks.tick();
    assertThat(hooks.pulling(player)).isFalse();

    harness.inArena.clear();
    harness.clock.advance(Duration.ofSeconds(4));
    hooks.use(player, GearKind.GRAPPLING_HOOK_3);
    assertThat(hooks.pulling(player)).isTrue();
    player.disconnect();
    assertThat(checks.paused).isEmpty();
  }

  private final class Fights implements CombatStatus {
    @Override
    public Optional<Duration> remaining(UUID id) {
      return fighting.contains(id) ? Optional.of(Duration.ofSeconds(9)) : Optional.empty();
    }
  }

  /** An anti-cheat that remembers whom it leaves alone. */
  private static final class Checks implements FlightChecks {
    private final Set<UUID> paused = new HashSet<>();

    @Override
    public boolean ready(UUID id) {
      return true;
    }

    @Override
    public boolean beginAssistance(UUID id) {
      return paused.add(id);
    }

    @Override
    public void endAssistance(UUID id) {
      paused.remove(id);
    }

    @Override
    public void stop() {
      paused.clear();
    }
  }
}
