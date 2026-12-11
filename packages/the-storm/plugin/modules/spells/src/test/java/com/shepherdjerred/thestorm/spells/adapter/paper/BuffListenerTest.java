package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.bukkit.Location;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Zombie;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Damage buffs through MockBukkit's damage events. The test server deals a reflected blow through
 * the event bus too, and MockBukkit reports every hit from a creature as a melee attack; so these
 * tests also prove that a hit raised while reactions run never reacts again, whatever its cause.
 */
final class BuffListenerTest {

  private final Harness harness = new Harness();
  private final SpellState state = new SpellState();
  private final Guard guard = new Guard(harness.protection);
  private final SealedWorlds sealed = new SealedWorlds();
  private final Canceller canceller = new Canceller();
  private int magicHits;
  private final Harm harm = new Harm(guard, state, harness.clock, Optional.of(this::serverDamage));
  private final BuffListener listener =
      new BuffListener(
          new Lasting.Parts(
              harness.server,
              harness.clock,
              new Targets(Set.of()),
              guard,
              harm,
              SpellsPaper.fx(harness.config),
              state,
              sealed));
  private PlayerMock alice;
  private PlayerMock bob;

  /** A god-mode plugin that cancels the next damage event when asked. */
  static final class Canceller implements Listener {
    private boolean cancelNext;

    @EventHandler(priority = EventPriority.LOW)
    void onDamage(EntityDamageEvent event) {
      if (cancelNext) {
        cancelNext = false;
        event.setCancelled(true);
      }
    }
  }

  @BeforeEach
  void setUp() {
    var plugins = harness.server.getPluginManager();
    plugins.registerEvents(canceller, harness.plugin);
    plugins.registerEvents(listener, harness.plugin);
    plugins.registerEvents(harm, harness.plugin);
    alice = harness.server.addPlayer();
    bob = harness.server.addPlayer();
    alice.teleport(new Location(harness.world, -10.5, 64, 0.5));
    bob.teleport(new Location(harness.world, -8.5, 64, 0.5));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  /** Damage from {@code source}, through the event bus as the server deals it. */
  private boolean serverDamage(LivingEntity target, double amount, Player source) {
    magicHits++;
    return !hit(source, target, amount).isCancelled();
  }

  private static EntityDamageEvent hit(Entity attacker, LivingEntity victim, double amount) {
    var type = attacker instanceof Player ? DamageType.PLAYER_ATTACK : DamageType.MOB_ATTACK;
    var source =
        DamageSource.builder(type).withCausingEntity(attacker).withDirectEntity(attacker).build();
    return ((LivingEntityMock) victim).simulateDamage(amount, source);
  }

  private void thorns(Player holder) {
    var id = holder.getUniqueId();
    state
        .buffs()
        .grant(
            new Buffs.Buff(
                id,
                id,
                "thornskin",
                List.of(new Buffs.Hook.Reflect(2, 0)),
                harness.clock.instant().plus(Duration.ofSeconds(20))));
  }

  @Test
  void thornsHurtAMeleeAttackerOnce() {
    thorns(alice);

    hit(bob, alice, 5);

    assertThat(alice.getHealth()).isEqualTo(15);
    assertThat(bob.getHealth()).isEqualTo(18);
    assertThat(magicHits).isEqualTo(1);
    assertThat(listener.settled()).isTrue();
  }

  @Test
  void twoThornskinsNeverBounceDamageBackAndForth() {
    thorns(alice);
    thorns(bob);

    hit(bob, alice, 5);

    assertThat(alice.getHealth()).isEqualTo(15);
    assertThat(bob.getHealth()).isEqualTo(18);
    assertThat(magicHits).isEqualTo(1);
    assertThat(listener.settled()).isTrue();
  }

  @Test
  void thornsSpareAnAttackerTheHolderMayNotHarm() {
    thorns(alice);
    alice.teleport(new Location(harness.world, 2.5, 64, 0.5));
    bob.teleport(new Location(harness.world, 4.5, 64, 0.5));

    hit(bob, alice, 5);

    assertThat(bob.getHealth()).isEqualTo(20);
    assertThat(magicHits).isZero();
  }

  @Test
  void aCancelledHitDrawsNoThorns() {
    thorns(alice);
    canceller.cancelNext = true;

    hit(bob, alice, 5);

    assertThat(alice.getHealth()).isEqualTo(20);
    assertThat(bob.getHealth()).isEqualTo(20);
    assertThat(listener.settled()).isTrue();
  }

  @Test
  void aWreathBurnsWhatTheHolderHitsAndWhatHitsIt() {
    var id = alice.getUniqueId();
    state
        .buffs()
        .grant(
            new Buffs.Buff(
                id,
                id,
                "flamewreath",
                List.of(new Buffs.Hook.Reflect(0, 80), new Buffs.Hook.Ignite(80)),
                harness.clock.instant().plus(Duration.ofSeconds(15))));
    var struck = harness.world.spawn(new Location(harness.world, -9.5, 64, 2.5), Zombie.class);
    var striker = harness.world.spawn(new Location(harness.world, -11.5, 64, 2.5), Zombie.class);

    hit(alice, struck, 3);
    hit(striker, alice, 3);

    assertThat(struck.getFireTicks()).isEqualTo(80);
    assertThat(striker.getFireTicks()).isEqualTo(80);
    assertThat(magicHits).isZero();
  }

  @Test
  void aHexRaisesTheDamageItsHolderTakesUntilItEnds() {
    state
        .buffs()
        .grant(
            new Buffs.Buff(
                bob.getUniqueId(),
                alice.getUniqueId(),
                "hex",
                List.of(new Buffs.Hook.Vulnerable(1.25)),
                harness.clock.instant().plus(Duration.ofSeconds(10))));

    var hexed = hit(alice, bob, 4);
    harness.clock.advance(Duration.ofSeconds(10));
    var plain = hit(alice, bob, 4);

    assertThat(hexed.getDamage()).isEqualTo(5);
    assertThat(plain.getDamage()).isEqualTo(4);
    assertThat(bob.getHealth()).isEqualTo(11);
  }

  @Test
  void buffsDoNothingInASealedWorld() {
    thorns(alice);
    sealed.seal(harness.world);

    hit(bob, alice, 5);

    assertThat(bob.getHealth()).isEqualTo(20);
  }
}
