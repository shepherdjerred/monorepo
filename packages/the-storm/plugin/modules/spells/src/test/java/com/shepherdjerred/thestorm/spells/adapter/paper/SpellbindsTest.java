package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.WeatherType;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Snowball;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Personal storms, tethers and held projectiles each give back what they changed: a player's own
 * weather, a creature's freedom, a projectile's flight. Wilderness is west of x = 0 ({@link
 * FakeProtection}).
 */
final class SpellbindsTest {

  private static final Duration STORM = Duration.ofSeconds(20);
  private static final TetherTimer.Leash LEASH =
      new TetherTimer.Leash(SpellKind.TETHER, 4, 0.6, Duration.ofSeconds(8));
  private static final Duration HELD = Duration.ofSeconds(5);

  private final Harness harness = new Harness();
  private final SpellState state = new SpellState();
  private final Guard guard = new Guard(harness.protection);
  private final Lasting.Parts parts =
      new Lasting.Parts(
          harness.server,
          harness.clock,
          new Targets(Set.of()),
          guard,
          new Harm(guard, state, harness.clock, Optional.of(SpellbindsTest::serverDamage)),
          SpellsPaper.fx(harness.config),
          state,
          new SealedWorlds());
  private final Spellbinds binds = new Spellbinds(parts);
  private PlayerMock caster;
  private PlayerMock other;

  private static boolean serverDamage(LivingEntity target, double amount, Player source) {
    target.setHealth(Math.max(0, target.getHealth() - amount));
    return true;
  }

  @BeforeEach
  void setUp() {
    binds
        .listeners()
        .forEach(
            listener -> harness.server.getPluginManager().registerEvents(listener, harness.plugin));
    caster = harness.server.addPlayer("Caster");
    other = harness.server.addPlayer("Other");
    caster.teleport(new Location(harness.world, -20.5, 64, 0.5));
    other.teleport(new Location(harness.world, -10.5, 64, 0.5));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private void quit(Player player) {
    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerQuitEvent(
                player, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));
  }

  @Test
  void aPersonalStormRainsOnItsPlayerAloneUntilItRunsOut() {
    binds.skies().storm(caster, STORM);

    assertThat(caster.getPlayerWeather()).isEqualTo(WeatherType.DOWNFALL);
    assertThat(other.getPlayerWeather()).isNull();
    assertThat(harness.world.hasStorm()).isFalse();

    harness.clock.advance(STORM.minusSeconds(1));
    binds.tick();
    assertThat(caster.getPlayerWeather()).isEqualTo(WeatherType.DOWNFALL);

    harness.clock.advance(Duration.ofSeconds(1));
    binds.tick();
    assertThat(caster.getPlayerWeather()).isNull();
    assertThat(binds.skies().storming(caster)).isFalse();
  }

  @Test
  void theStormThatEndsLaterHolds() {
    binds.skies().storm(caster, STORM);
    binds.skies().storm(caster, Duration.ofSeconds(5));

    harness.clock.advance(Duration.ofSeconds(10));
    binds.tick();

    assertThat(caster.getPlayerWeather()).isEqualTo(WeatherType.DOWNFALL);
  }

  @Test
  void aPersonalStormClearsWhenItsPlayerLeavesChangesWorldOrThePluginStops() {
    binds.skies().storm(caster, STORM);
    binds.skies().storm(other, STORM);
    var third = harness.server.addPlayer("Third");
    binds.skies().storm(third, STORM);

    quit(caster);
    harness
        .server
        .getPluginManager()
        .callEvent(new PlayerChangedWorldEvent(other, harness.server.addSimpleWorld("elsewhere")));

    assertThat(caster.getPlayerWeather()).isNull();
    assertThat(other.getPlayerWeather()).isNull();
    assertThat(third.getPlayerWeather()).isEqualTo(WeatherType.DOWNFALL);

    binds.endAll();
    assertThat(third.getPlayerWeather()).isNull();
  }

  @Test
  void aTetheredCreatureIsYankedBackOnlyPastItsLeash() {
    var anchor = other.getLocation();
    binds.tethers().bind(caster, other, anchor, LEASH);

    other.teleport(anchor.clone().add(3, 0, 0));
    other.setVelocity(new Vector());
    binds.tick();
    assertThat(other.getVelocity()).as("slack").isEqualTo(new Vector());

    other.teleport(anchor.clone().add(-8, 0, 0));
    binds.tick();
    assertThat(other.getVelocity().getX()).as("pulled back east").isPositive();
    assertThat(binds.tethers().bound(other)).isTrue();
  }

  @Test
  void aTetherBreaksWhenItsCreatureReachesProtectedLand() {
    var anchor = new Location(harness.world, -2.5, 64, 0.5);
    other.teleport(anchor);
    binds.tethers().bind(caster, other, anchor, LEASH);

    other.teleport(new Location(harness.world, 3.5, 64, 0.5));
    other.setVelocity(new Vector());
    binds.tick();

    assertThat(other.getVelocity()).as("the claim refuses the yank").isEqualTo(new Vector());
    assertThat(binds.tethers().bound(other)).isFalse();
  }

  @Test
  void aTetherEndsWithItsTimeItsCasterOrItsCreature() {
    var zombie = harness.world.spawn(new Location(harness.world, -12, 64, 0), Zombie.class);
    binds.tethers().bind(caster, other, other.getLocation(), LEASH);
    binds.tethers().bind(caster, zombie, zombie.getLocation(), LEASH);

    harness.clock.advance(LEASH.lasts());
    binds.tick();
    assertThat(binds.tethers().bound(other)).isFalse();

    binds.tethers().bind(caster, other, other.getLocation(), LEASH);
    quit(caster);
    assertThat(binds.tethers().bound(other)).isFalse();

    binds.tethers().bind(other, zombie, zombie.getLocation(), LEASH);
    zombie.setHealth(0);
    binds.tick();
    assertThat(binds.tethers().bound(zombie)).isFalse();
  }

  private Snowball arrow(Entity shooter, double x) {
    var arrow = harness.world.spawn(new Location(harness.world, x, 70, 0.5), Snowball.class);
    if (shooter instanceof LivingEntity living) {
      arrow.setShooter(living);
    }
    arrow.setVelocity(new Vector(1.5, 0.25, 0));
    return arrow;
  }

  private static void assertFlying(Snowball arrow) {
    assertThat(arrow.isValid()).isTrue();
    assertThat(arrow.getVelocity()).isEqualTo(new Vector(1.5, 0.25, 0));
    assertThat(arrow.hasGravity()).isTrue();
    assertThat(arrow.getPersistentDataContainer().getKeys()).isEmpty();
  }

  @Test
  void aHeldProjectileHangsStillThenFliesOnExactlyAsItWas() {
    var arrow = arrow(other, -12);

    assertThat(binds.projectiles().hold(caster, arrow, HELD)).isTrue();
    assertThat(arrow.getVelocity()).isEqualTo(new Vector());
    assertThat(arrow.hasGravity()).isFalse();
    assertThat(binds.projectiles().hold(caster, arrow, HELD)).as("held once").isFalse();

    harness.clock.advance(HELD.minusSeconds(1));
    binds.tick();
    assertThat(arrow.getVelocity()).isEqualTo(new Vector());

    harness.clock.advance(Duration.ofSeconds(1));
    binds.tick();
    assertFlying(arrow);
    assertThat(binds.projectiles().holds(arrow)).isFalse();
  }

  @Test
  void theCastersOwnShotsAndShotsItMayNotTouchFlyOn() {
    var own = arrow(caster, -12);
    var protectedShooter = harness.server.addPlayer("Resident");
    protectedShooter.teleport(new Location(harness.world, 5.5, 64, 0.5));
    var fromTheClaim = arrow(protectedShooter, -12);

    assertThat(binds.projectiles().hold(caster, own, HELD)).isFalse();
    assertThat(binds.projectiles().hold(caster, fromTheClaim, HELD)).isFalse();
    assertFlying(own);
    assertFlying(fromTheClaim);
  }

  @Test
  void aHeldProjectileFliesOnWhenItsChunkUnloadsItsCasterLeavesOrThePluginStops() {
    var unloaded = arrow(other, -12);
    var left = arrow(other, -13);
    var stopped = arrow(caster, -14);
    binds.projectiles().hold(caster, unloaded, HELD);
    binds.projectiles().hold(caster, left, HELD);
    binds.projectiles().hold(other, stopped, HELD);

    harness
        .server
        .getPluginManager()
        .callEvent(
            new EntitiesUnloadEvent(unloaded.getLocation().getChunk(), List.<Entity>of(unloaded)));
    assertFlying(unloaded);

    quit(caster);
    assertFlying(left);
    assertThat(stopped.hasGravity()).isFalse();

    binds.endAll();
    assertFlying(stopped);
  }

  @Test
  void aProjectileACrashSavedHeldFliesOnWhenItLoads() {
    var arrow = arrow(other, -12);
    binds.projectiles().hold(caster, arrow, HELD);
    // The server died with the arrow held; the next run has no record of it.
    var restarted = new HeldProjectiles(parts);
    harness.server.getPluginManager().registerEvents(restarted, harness.plugin);

    harness
        .server
        .getPluginManager()
        .callEvent(new EntitiesLoadEvent(arrow.getLocation().getChunk(), List.<Entity>of(arrow)));

    assertFlying(arrow);
  }

  @Test
  void aHeldProjectileFliesOnWhenItsCasterDies() {
    var arrow = arrow(other, -12);
    assertThat(binds.projectiles().hold(caster, arrow, HELD)).isTrue();
    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerDeathEvent(
                caster,
                DamageSource.builder(DamageType.GENERIC).build(),
                List.of(),
                0,
                Component.empty(),
                true));

    assertFlying(arrow);
    assertThat(binds.projectiles().holds(arrow)).isFalse();
  }
}
