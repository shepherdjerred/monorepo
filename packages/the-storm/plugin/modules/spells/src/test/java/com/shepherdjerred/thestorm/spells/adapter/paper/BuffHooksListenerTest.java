package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Snowball;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityShootBowEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffectType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Immunity, last stands, death marks and smites through MockBukkit's damage events. The test server
 * deals a spell's damage through the event bus as a creature's attack, so these tests also prove
 * that a burst or a bolt never sets off another.
 */
final class BuffHooksListenerTest {

  private static final Duration TEN_MINUTES = Duration.ofMinutes(10);

  private final Harness harness = new Harness();

  /** A world that can show a lightning flash, which MockBukkit's own cannot. */
  private final SightWorld world = world();

  private final SpellState state = new SpellState();
  private final Guard guard = new Guard(harness.protection);
  private int magicHits;
  private final Harm harm = new Harm(guard, state, harness.clock, Optional.of(this::serverDamage));
  private final Lasting.Parts parts =
      new Lasting.Parts(
          harness.server,
          harness.clock,
          new Targets(Set.of()),
          guard,
          harm,
          SpellsPaper.fx(harness.config),
          state,
          new SealedWorlds());
  private final BuffHooksListener listener = new BuffHooksListener(parts);
  private final Lasting lasting = new Lasting(parts);
  private PlayerMock alice;
  private PlayerMock bob;

  @BeforeEach
  void setUp() {
    var plugins = harness.server.getPluginManager();
    plugins.registerEvents(listener, harness.plugin);
    plugins.registerEvents(harm, harness.plugin);
    alice = harness.server.addPlayer();
    bob = harness.server.addPlayer();
    alice.teleport(new Location(world, -10.5, 64, 0.5));
    bob.teleport(new Location(world, -8.5, 64, 0.5));
  }

  private SightWorld world() {
    var sight = new SightWorld(harness.server, "hooks");
    harness.server.addWorld(sight);
    return sight;
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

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

  private void grant(LivingEntity holder, UUID caster, String spell, Buffs.Hook hook) {
    state
        .buffs()
        .grant(
            new Buffs.Buff(
                holder.getUniqueId(),
                caster,
                spell,
                List.of(hook),
                harness.clock.instant().plus(TEN_MINUTES)));
  }

  private Zombie zombie() {
    var zombie = world.spawn(new Location(world, -6.5, 64, 0.5), Zombie.class);
    zombie.setHealth(20);
    return zombie;
  }

  @Test
  void anImmuneHolderTakesNoHit() {
    grant(bob, alice.getUniqueId(), "aegis", new Buffs.Hook.Immune());

    var punch = hit(alice, bob, 5);
    assertThat(punch.isCancelled()).isTrue();
    assertThat(bob.getHealth()).isEqualTo(20.0);

    assertThat(listener.settled()).isTrue();
  }

  @Test
  void aFrozenPlayerCannotLaunchNewProjectilesAndOlderShotsStillLand() {
    var projectile = world.spawn(alice.getLocation(), Snowball.class);
    projectile.setShooter(alice);
    var beforeFreeze = new ProjectileLaunchEvent(projectile);
    harness.server.getPluginManager().callEvent(beforeFreeze);
    assertThat(beforeFreeze.isCancelled()).isFalse();

    grant(alice, bob.getUniqueId(), "stasis", new Buffs.Hook.Harmless());
    var attempted = world.spawn(alice.getLocation(), Snowball.class);
    attempted.setShooter(alice);
    var launch = new ProjectileLaunchEvent(attempted);
    var releaseBow =
        new EntityShootBowEvent(
            alice,
            ItemStack.of(Material.BOW),
            ItemStack.of(Material.ARROW),
            attempted,
            EquipmentSlot.HAND,
            1,
            true);
    harness.server.getPluginManager().callEvent(launch);
    harness.server.getPluginManager().callEvent(releaseBow);

    assertThat(launch.isCancelled()).isTrue();
    assertThat(releaseBow.isCancelled()).isTrue();
    var oldShot =
        DamageSource.builder(DamageType.ARROW)
            .withCausingEntity(alice)
            .withDirectEntity(projectile)
            .build();
    assertThat(bob.simulateDamage(2, oldShot).isCancelled()).isFalse();
    assertThat(bob.getHealth()).isEqualTo(18);
  }

  @Test
  void aHarmlessHolderDealsNothing() {
    grant(alice, bob.getUniqueId(), "stasis", new Buffs.Hook.Harmless());

    assertThat(hit(alice, bob, 5).isCancelled()).isTrue();
    assertThat(hit(bob, alice, 5).isCancelled()).isFalse();
  }

  @Test
  void aLastStandSavesItsHolderFromOneKillingBlowOnly() {
    grant(bob, bob.getUniqueId(), "phoenix", new Buffs.Hook.LastStand(8, 80, 200));

    var grazed = hit(alice, bob, 5);
    assertThat(grazed.isCancelled()).as("not lethal: the stand waits").isFalse();
    assertThat(bob.getHealth()).isEqualTo(15.0);

    var lethal = hit(alice, bob, 30);
    assertThat(lethal.isCancelled()).isTrue();
    assertThat(bob.getHealth()).isEqualTo(8.0);
    assertThat(bob.getFireTicks()).isGreaterThanOrEqualTo(80);
    assertThat(bob.getPotionEffect(PotionEffectType.FIRE_RESISTANCE)).isNotNull();
    assertThat(state.buffs().has(bob.getUniqueId(), "phoenix", harness.clock.instant())).isFalse();

    var second = hit(alice, bob, 30);
    assertThat(second.isCancelled()).as("spent").isFalse();
    assertThat(bob.getHealth()).isZero();
  }

  @Test
  void aLastStandUsesHealthAfterAbsorption() {
    bob.setHealth(10);
    bob.setAbsorptionAmount(4);
    grant(bob, bob.getUniqueId(), "phoenix", new Buffs.Hook.LastStand(8, 80, 200));

    // MockBukkit takes the final event damage directly, so supply amounts after absorption.
    var grazed = hit(alice, bob, 9);
    assertThat(grazed.isCancelled()).isFalse();
    assertThat(state.buffs().has(bob.getUniqueId(), "phoenix", harness.clock.instant())).isTrue();

    bob.setHealth(10);
    var lethal = hit(alice, bob, 10);
    assertThat(lethal.isCancelled()).isTrue();
    assertThat(bob.getHealth()).isEqualTo(8.0);
    assertThat(state.buffs().has(bob.getUniqueId(), "phoenix", harness.clock.instant())).isFalse();
  }

  @Test
  void aDeathMarkBurstsOnceWithAShareOfWhatItsHolderTook() {
    var zombie = zombie();
    state
        .buffs()
        .grant(
            new Buffs.Buff(
                zombie.getUniqueId(),
                alice.getUniqueId(),
                "deathmark",
                List.of(new Buffs.Hook.Accrue(0.4, 40, 0)),
                harness.clock.instant().plusSeconds(8)));

    hit(alice, zombie, 4);
    hit(bob, zombie, 6);
    assertThat(zombie.getHealth()).isEqualTo(10.0);

    harness.clock.advance(Duration.ofSeconds(8));
    lasting.tick();

    assertThat(magicHits).as("one burst").isEqualTo(1);
    assertThat(zombie.getHealth()).isEqualTo(6.0);

    harness.clock.advance(Duration.ofSeconds(8));
    lasting.tick();
    assertThat(magicHits).as("the burst set off nothing").isEqualTo(1);
  }

  @Test
  void aMarkWhoseCasterLeftOwesNothing() {
    var zombie = zombie();
    var ghost = UUID.randomUUID();
    state
        .buffs()
        .grant(
            new Buffs.Buff(
                zombie.getUniqueId(),
                ghost,
                "deathmark",
                List.of(new Buffs.Hook.Accrue(0.4, 40, 0)),
                harness.clock.instant().plusSeconds(8)));
    hit(alice, zombie, 10);

    harness.clock.advance(Duration.ofSeconds(8));
    lasting.tick();

    assertThat(magicHits).isZero();
    assertThat(zombie.getHealth()).isEqualTo(10.0);
  }

  @Test
  void aSmitingHoldersMeleeHitCallsOneBoltThatNeverCallsAnother() {
    var zombie = zombie();
    grant(alice, alice.getUniqueId(), "stormlord", new Buffs.Hook.Smite(6));

    hit(alice, zombie, 2);

    assertThat(magicHits).isEqualTo(1);
    assertThat(zombie.getHealth()).isEqualTo(12.0);
    assertThat(listener.settled()).isTrue();

    hit(bob, zombie, 2);
    assertThat(magicHits).as("only the holder's hits smite").isEqualTo(1);
  }
}
