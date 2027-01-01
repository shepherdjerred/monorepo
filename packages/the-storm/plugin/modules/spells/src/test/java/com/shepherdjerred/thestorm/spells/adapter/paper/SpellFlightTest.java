package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.flight.Grounding;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Mannequin;
import org.bukkit.entity.Zombie;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.potion.PotionEffectType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Spell flight in a MockBukkit world: every way a flight ends puts the flier back as they were,
 * including after a crash, and a spirit stays tethered, hidden and harmless. Wilderness is west of
 * x = 0 ({@link FakeProtection}).
 */
final class SpellFlightTest {

  private static final Duration TEN = Duration.ofSeconds(10);

  private final Harness harness = new Harness();
  private final SpellState state = new SpellState();
  private final Guard guard = new Guard(harness.protection);
  private final SealedWorlds sealed = new SealedWorlds();
  private final Set<UUID> inArena = new HashSet<>();
  private final Summons summons =
      new Summons(
          new Lasting.Parts(
              harness.server,
              harness.clock,
              new Targets(Set.of()),
              guard,
              new Harm(guard, state, harness.clock, harness.say),
              SpellsPaper.fx(harness.config),
              state,
              sealed),
          new Allies(Optional.empty()));
  private final ArenaSessions arenas = inArena::contains;
  private final SpellFlight flight =
      new SpellFlight(
          new SpellFlight.Parts(
              harness.plugin,
              new ServerClock(harness.server, harness.clock),
              guard,
              sealed,
              state,
              summons,
              () -> Optional.of(arenas),
              harness.say));
  private PlayerMock caster;
  private PlayerMock other;
  private Location start;

  @BeforeEach
  void setUp() {
    var plugins = harness.server.getPluginManager();
    plugins.registerEvents(summons, harness.plugin);
    plugins.registerEvents(flight, harness.plugin);
    caster = harness.server.addPlayer();
    start = new Location(harness.world, -20.5, 64, 0.5, 45, 0);
    caster.teleport(start);
    other = harness.server.addPlayer();
    other.teleport(new Location(harness.world, -25.5, 64, 0.5));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private <E extends org.bukkit.event.Event> E call(E event) {
    harness.server.getPluginManager().callEvent(event);
    return event;
  }

  private Entity project() {
    var body =
        summons
            .summon(
                caster,
                start,
                new Summons.Spec<>(
                    SpellKind.ASTRAL,
                    Mannequin.class,
                    Duration.ofSeconds(12),
                    1,
                    Summons.Hurt.VANISHES,
                    0,
                    spawned -> {},
                    Summons.Behaviour.none()))
            .orElseThrow();
    flight.project(caster, SpellKind.ASTRAL, TEN, new SpellFlight.Tether(body, 32));
    return body;
  }

  private void assertGrounded() {
    assertThat(caster.getAllowFlight()).isFalse();
    assertThat(caster.isFlying()).isFalse();
    assertThat(caster.getGameMode()).isEqualTo(GameMode.SURVIVAL);
    assertThat(SpellFlight.marker(caster)).isEmpty();
    assertThat(flight.aloft(caster)).isFalse();
  }

  @Test
  void skyfallFliesThenGlidesDownSafely() {
    flight.fly(caster, SpellKind.SKYFALL, TEN, 20);

    assertThat(caster.getAllowFlight()).isTrue();
    assertThat(caster.isFlying()).isTrue();
    assertThat(SpellFlight.marker(caster)).isPresent();

    harness.clock.advance(TEN);
    flight.tick();

    assertGrounded();
    assertThat(caster.hasPotionEffect(PotionEffectType.SLOW_FALLING)).isTrue();
    assertThat(state.featherFall().running(caster.getUniqueId(), harness.clock.instant())).isTrue();
  }

  @Test
  void aCreativeFliersFlightIsGivenBack() {
    caster.setGameMode(GameMode.CREATIVE);
    caster.setAllowFlight(true);
    caster.setFlying(true);
    flight.fly(caster, SpellKind.SKYFALL, TEN, 20);

    flight.endAll();

    assertThat(caster.getGameMode()).isEqualTo(GameMode.CREATIVE);
    assertThat(caster.getAllowFlight()).isTrue();
    assertThat(caster.isFlying()).isTrue();
  }

  @Test
  void aSpiritIsHiddenAndReturnsToItsBodyWhenTimeRunsOut() {
    project();
    caster.setLocation(new Location(harness.world, -30.5, 70, 8.5));

    assertThat(other.canSee(caster)).isFalse();

    harness.clock.advance(TEN);
    flight.tick();

    assertGrounded();
    assertThat(other.canSee(caster)).isTrue();
    assertThat(caster.getLocation().toVector()).isEqualTo(start.toVector());
  }

  @Test
  void aHitOnTheBodyEndsTheProjection() {
    var body = project();
    caster.setLocation(new Location(harness.world, -30.5, 70, 8.5));

    var zombie = harness.world.spawn(new Location(harness.world, -19.5, 64, 0.5), Zombie.class);
    ((LivingEntityMock) body).simulateDamage(2, zombie);
    flight.tick();

    assertThat(body.isValid()).isFalse();
    assertGrounded();
    assertThat(caster.getLocation().toVector()).isEqualTo(start.toVector());
  }

  @Test
  void leavingMidFlightPutsTheSpiritBack() {
    project();
    caster.setLocation(new Location(harness.world, -30.5, 70, 8.5));

    call(new PlayerQuitEvent(caster, Component.empty(), PlayerQuitEvent.QuitReason.KICKED));

    assertGrounded();
    assertThat(caster.getLocation().toVector()).isEqualTo(start.toVector());
  }

  @Test
  void anOldCreativeMarkerCannotGrantCreativeOrFlightInSurvival() {
    SpellFlight.leaveMarker(
        caster, new Grounding("CREATIVE", true, true, Optional.empty(), 0, false));
    caster.setAllowFlight(true);
    caster.setFlying(true);

    call(new PlayerJoinEvent(caster, Component.empty()));

    assertGrounded();
  }

  @Test
  void changingModeEndsFlightWithoutRestoringTheOldMode() {
    flight.fly(caster, SpellKind.SKYFALL, TEN, 20);
    caster.setGameMode(GameMode.CREATIVE);
    flight.endAll();

    assertThat(caster.getGameMode()).isEqualTo(GameMode.CREATIVE);
    assertThat(SpellFlight.marker(caster)).isEmpty();
  }

  @Test
  void aCrashMidFlightIsUndoneAtTheNextJoin() {
    SpellFlight.leaveMarker(
        caster,
        new Grounding(
            "SURVIVAL",
            false,
            false,
            Optional.of(
                new Grounding.Place(
                    harness.world.getKey().asString(),
                    new Vec3(start.getX(), start.getY(), start.getZ()),
                    45,
                    0)),
            0,
            true));
    caster.setAllowFlight(true);
    caster.setFlying(true);
    caster.teleport(new Location(harness.world, -40.5, 80, 0.5));

    call(new PlayerJoinEvent(caster, Component.empty()));

    assertGrounded();
    assertThat(caster.getLocation().toVector()).isEqualTo(start.toVector());
  }

  @Test
  void aSpiritCannotStrayPastItsTetherOrIntoLandItsCasterMayNotBuildOn() {
    project();
    var from = caster.getLocation();

    assertThat(move(from, new Location(harness.world, -10.5, 64, 0.5)).isCancelled()).isFalse();
    assertThat(move(from, new Location(harness.world, -60.5, 64, 0.5)).isCancelled()).isTrue();
    assertThat(move(from, new Location(harness.world, 1.5, 64, 0.5)).isCancelled()).isTrue();
  }

  @Test
  void aSpiritCannotUseAnything() {
    project();

    var use =
        call(new PlayerInteractEvent(caster, Action.RIGHT_CLICK_AIR, null, null, BlockFace.SELF));

    assertThat(use.useItemInHand()).isEqualTo(org.bukkit.event.Event.Result.DENY);
  }

  @Test
  void flightIsRefusedInAnArenaAndWhileAloft() {
    inArena.add(caster.getUniqueId());
    assertThat(flight.refusal(caster)).contains(new Refusal.InArena());

    inArena.clear();
    assertThat(flight.refusal(caster)).isEmpty();
    flight.fly(caster, SpellKind.SKYFALL, TEN, 20);
    assertThat(flight.refusal(caster)).contains(new Refusal.Aloft());
  }

  @Test
  void enteringAnArenaMidFlightEndsIt() {
    flight.fly(caster, SpellKind.SKYFALL, TEN, 20);
    inArena.add(caster.getUniqueId());

    flight.tick();

    assertGrounded();
  }

  private PlayerMoveEvent move(Location from, Location to) {
    return call(new PlayerMoveEvent(caster, from, to));
  }
}
