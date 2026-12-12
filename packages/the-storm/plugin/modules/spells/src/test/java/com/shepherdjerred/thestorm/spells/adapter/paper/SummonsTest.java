package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.Wards;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Bee;
import org.bukkit.entity.Entity;
import org.bukkit.entity.IronGolem;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityTargetEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Summons in a MockBukkit world: never saved, never dropping anything, never anyone's to lead or
 * use, gone with their time, their caster and the plugin, and never turned on their caster or a
 * protected creature. Wilderness is west of x = 0 ({@link FakeProtection}).
 */
final class SummonsTest {

  private final Harness harness = new Harness();
  private final SpellState state = new SpellState();
  private final Guard guard = new Guard(harness.protection);
  private final Lasting.Parts parts =
      new Lasting.Parts(
          harness.server,
          harness.clock,
          new Targets(Set.of()),
          guard,
          new Harm(guard, state, harness.clock, harness.say),
          SpellsPaper.fx(harness.config),
          state,
          new SealedWorlds());
  private final Summons summons = new Summons(parts, new Allies(Optional.empty()));
  private PlayerMock caster;
  private PlayerMock stranger;

  @BeforeEach
  void setUp() {
    harness.server.getPluginManager().registerEvents(summons, harness.plugin);
    caster = harness.server.addPlayer();
    caster.teleport(new Location(harness.world, -10.5, 64, 0.5));
    stranger = harness.server.addPlayer();
    stranger.teleport(new Location(harness.world, -12.5, 64, 0.5));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private static Summons.Spec<IronGolem> golem(int cap, Summons.Hurt hurt) {
    return new Summons.Spec<>(
        SpellKind.EARTHGUARD,
        IronGolem.class,
        Duration.ofSeconds(10),
        cap,
        hurt,
        0,
        spawned -> spawned.setPlayerCreated(true),
        Summons.Behaviour.none());
  }

  private IronGolem summon(Summons.Spec<IronGolem> spec) {
    return summons.summon(caster, new Location(harness.world, -8.5, 64, 0.5), spec).orElseThrow();
  }

  private Zombie zombie(double x) {
    return harness.world.spawn(new Location(harness.world, x, 64, 0.5), Zombie.class);
  }

  private <E extends org.bukkit.event.Event> E call(E event) {
    harness.server.getPluginManager().callEvent(event);
    return event;
  }

  @Test
  void aSummonIsNeverSavedAndCarriesItsCastersMarker() {
    var golem = summon(golem(1, Summons.Hurt.FIGHTS));

    assertThat(golem.isPersistent()).isFalse();
    assertThat(
            golem
                .getPersistentDataContainer()
                .get(new NamespacedKey("thestorm", "spell_summon"), PersistentDataType.STRING))
        .isEqualTo(caster.getUniqueId().toString());
    assertThat(summons.isSummon(golem)).isTrue();
    assertThat(summons.of(caster, SpellKind.EARTHGUARD)).containsExactly(golem);
  }

  @Test
  void aSummonThatDiesDropsNothing() {
    var golem = summon(golem(1, Summons.Hurt.FIGHTS));
    var drops = new ArrayList<>(List.of(ItemStack.of(Material.IRON_INGOT, 4)));

    var death =
        call(
            new EntityDeathEvent(
                golem, DamageSource.builder(DamageType.GENERIC).build(), drops, 5));

    assertThat(death.getDrops()).isEmpty();
    assertThat(death.getDroppedExp()).isZero();
    assertThat(summons.isSummon(golem)).isFalse();
  }

  @Test
  void nobodyMayLeadUseOrTradeWithASummon() {
    var golem = summon(golem(1, Summons.Hurt.FIGHTS));

    assertThat(call(new PlayerInteractEntityEvent(stranger, golem)).isCancelled()).isTrue();
    assertThat(call(new PlayerInteractEntityEvent(caster, golem)).isCancelled()).isTrue();
  }

  @Test
  void summonsVanishWithTheirTimeTheirCapAndTheirCaster() {
    var first = summon(golem(1, Summons.Hurt.FIGHTS));
    var second = summon(golem(1, Summons.Hurt.FIGHTS));

    assertThat(first.isValid()).isFalse();
    assertThat(second.isValid()).isTrue();

    harness.clock.advance(Duration.ofSeconds(10));
    summons.tick();
    assertThat(second.isValid()).isFalse();

    var third = summon(golem(1, Summons.Hurt.FIGHTS));
    call(new PlayerQuitEvent(caster, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));
    assertThat(third.isValid()).isFalse();
  }

  @Test
  void aWorldChangeAndShutdownRemoveEverySummon() {
    var golem = summon(golem(1, Summons.Hurt.FIGHTS));
    call(new PlayerChangedWorldEvent(caster, harness.world));
    assertThat(golem.isValid()).isFalse();

    var other = summon(golem(1, Summons.Hurt.FIGHTS));
    summons.removeAll();
    assertThat(other.isValid()).isFalse();
    assertThat(summons.isSummon(other)).isFalse();
  }

  @Test
  void aMarkedLeftoverFromACrashIsRemovedWhenItLoads() {
    var leftover = zombie(-20.5);
    leftover
        .getPersistentDataContainer()
        .set(
            new NamespacedKey("thestorm", "spell_summon"),
            PersistentDataType.STRING,
            caster.getUniqueId().toString());
    var wild = zombie(-21.5);

    call(new EntitiesLoadEvent(leftover.getLocation().getChunk(), List.<Entity>of(leftover, wild)));

    assertThat(leftover.isValid()).isFalse();
    assertThat(wild.isValid()).isTrue();
  }

  @Test
  void aSummonNeverHitsItsCasterOrAMonsterOnLandTheCasterMayNotBuildOn() {
    var golem = summon(golem(1, Summons.Hurt.FIGHTS));
    var wild = zombie(-6.5);
    var farmed = zombie(6.5);

    assertThat(strike(golem, caster).isCancelled()).isTrue();
    assertThat(strike(golem, farmed).isCancelled()).isTrue();
    assertThat(strike(golem, wild).isCancelled()).isFalse();
    assertThat(target(golem, caster).isCancelled()).isTrue();
    assertThat(target(golem, wild).isCancelled()).isFalse();
  }

  @Test
  void aSwarmBeeCannotHitWhenItsCasterOrVictimIsInSanctuary() {
    harness
        .server
        .getPluginManager()
        .registerEvents(new SanctuaryListener(parts, summons), harness.plugin);
    var bee =
        summons
            .summon(
                caster,
                new Location(harness.world, -8.5, 64, 0.5),
                new Summons.Spec<>(
                    SpellKind.SWARM,
                    Bee.class,
                    Duration.ofSeconds(10),
                    1,
                    Summons.Hurt.FIGHTS,
                    0,
                    spawned -> {},
                    Summons.Behaviour.none()))
            .orElseThrow();

    assertThat(strike(bee, stranger).isCancelled()).isFalse();
    for (var sheltered : List.of(caster, stranger)) {
      var at = sheltered.getLocation();
      state
          .sanctuaries()
          .raise(
              new Wards.Ward(
                  caster.getUniqueId(),
                  at.getWorld().getKey().asString(),
                  new Vec3(at.getX(), at.getY(), at.getZ()),
                  1,
                  0,
                  harness.clock.instant().plusSeconds(10)));
      assertThat(strike(bee, stranger).isCancelled()).isTrue();
    }
  }

  @Test
  void aDecoyVanishesWhenHitButNotWhenItLands() {
    var decoy = summon(golem(1, Summons.Hurt.VANISHES));

    var fall =
        ((LivingEntityMock) decoy).simulateDamage(3, DamageSource.builder(DamageType.FALL).build());
    assertThat(fall.isCancelled()).isTrue();
    assertThat(decoy.isValid()).isTrue();

    var hit = strike(zombie(-6.5), decoy);
    assertThat(hit.isCancelled()).isTrue();
    assertThat(decoy.isValid()).isFalse();
  }

  @Test
  void aMonsterAfterTheCasterTurnsOnTheirLuringDecoy() {
    var decoy =
        summons
            .summon(
                caster,
                new Location(harness.world, -8.5, 64, 0.5),
                new Summons.Spec<>(
                    SpellKind.MIRRORIMAGE,
                    IronGolem.class,
                    Duration.ofSeconds(10),
                    3,
                    Summons.Hurt.VANISHES,
                    16,
                    spawned -> {},
                    Summons.Behaviour.none()))
            .orElseThrow();
    var wild = zombie(-6.5);
    var farmed = zombie(6.5);

    assertThat(target(wild, caster).getTarget()).isEqualTo(decoy);
    assertThat(target(farmed, caster).getTarget()).isEqualTo(caster);
  }

  private static EntityDamageEvent strike(Entity attacker, Entity victim) {
    return ((LivingEntityMock) victim)
        .simulateDamage(
            4,
            DamageSource.builder(DamageType.MOB_ATTACK)
                .withCausingEntity(attacker)
                .withDirectEntity(attacker)
                .build());
  }

  private EntityTargetLivingEntityEvent target(Entity hunter, PlayerMock prey) {
    return call(
        new EntityTargetLivingEntityEvent(
            hunter, prey, EntityTargetEvent.TargetReason.CLOSEST_PLAYER));
  }

  private EntityTargetLivingEntityEvent target(Entity hunter, Zombie prey) {
    return call(
        new EntityTargetLivingEntityEvent(
            hunter, prey, EntityTargetEvent.TargetReason.CLOSEST_ENTITY));
  }
}
