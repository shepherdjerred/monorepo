package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.lasting.Volleys;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Cow;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.potion.PotionEffectType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * The lasting-spell primitives in a MockBukkit world: zones pulse only on what the caster may
 * affect, volleys are telegraphed then land on schedule, strides step every tick, and every one of
 * them (and every attribute modifier) ends when its caster leaves, dies, is silenced, or the module
 * stops. Wilderness is west of x = 0 ({@link FakeProtection}).
 */
final class LastingTest {

  private static final Duration SECOND = Duration.ofSeconds(1);
  private static final AttributeTimers.Change HALF =
      new AttributeTimers.Change(
          Attribute.SCALE, -0.5, AttributeModifier.Operation.MULTIPLY_SCALAR_1);
  private static final NamespacedKey PIXIE_KEY = new NamespacedKey("thestorm", "spell_pixie");

  private final Harness harness = new Harness();
  private final SpellState state = new SpellState();
  private final Guard guard = new Guard(harness.protection);
  private final Harm harm =
      new Harm(guard, state, harness.clock, Optional.of(LastingTest::serverDamage));
  private final SealedWorlds sealed = new SealedWorlds();
  private final Lasting lasting =
      new Lasting(
          new Lasting.Parts(
              harness.server,
              harness.clock,
              new Targets(Set.of()),
              guard,
              harm,
              SpellsPaper.fx(harness.config),
              state,
              sealed));
  private final LastingListener listener = new LastingListener(lasting);
  private PlayerMock caster;

  private static boolean serverDamage(LivingEntity target, double amount, Player source) {
    target.setHealth(Math.max(0, target.getHealth() - amount));
    return true;
  }

  @BeforeEach
  void setUp() {
    caster = new SightWorld.SeeingPlayer(harness.server, "Caster");
    harness.server.addPlayer(caster);
    caster.teleport(new Location(harness.world, -10.5, 64, 0.5));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  /** A zone of {@code kind}, four blocks across and pulsing each second for three seconds. */
  private static Auras.Aura aura(SpellKind kind) {
    return new Auras.Aura(kind, 4, SECOND, Duration.ofSeconds(3));
  }

  private <T extends LivingEntity> T spawn(Class<T> type, double x) {
    return harness.world.spawn(new Location(harness.world, x, 64, 0.5), type);
  }

  /** A zone straddling the claim's edge, recording who is inside at each pulse. */
  private List<List<LivingEntity>> zoneAtTheClaimEdge() {
    var pulses = new ArrayList<List<LivingEntity>>();
    lasting
        .auras()
        .fixed(
            caster,
            new Location(harness.world, -0.5, 64, 0.5),
            aura(SpellKind.CYCLONE),
            (owner, at, index) ->
                pulses.add(lasting.auras().inside(owner, at, 4, Targets.Mode.EFFECT)));
    return pulses;
  }

  @Test
  void aZonePulsesOnlyOnCreaturesItsCasterMayAffectUntilItFades() {
    var zombie = spawn(Zombie.class, -2.5);
    spawn(Cow.class, 1.5);
    var pulses = zoneAtTheClaimEdge();

    lasting.tick();
    harness.clock.advance(Duration.ofMillis(500));
    lasting.tick();
    harness.clock.advance(Duration.ofMillis(500));
    lasting.tick();
    harness.clock.advance(Duration.ofSeconds(2));
    lasting.tick();

    assertThat(pulses).hasSize(2).allSatisfy(inside -> assertThat(inside).containsExactly(zombie));
    assertThat(lasting.auras().open()).isZero();
  }

  @Test
  void aFollowingZoneIsCentredOnItsCasterWhereverTheyGo() {
    var centres = new ArrayList<Location>();
    lasting
        .auras()
        .following(caster, aura(SpellKind.STATICFIELD), (owner, at, index) -> centres.add(at));

    lasting.tick();
    caster.teleport(new Location(harness.world, -30.5, 64, 0.5));
    harness.clock.advance(SECOND);
    lasting.tick();

    assertThat(centres).extracting(Location::getX).containsExactly(-10.5, -30.5);
    assertThat(lasting.auras().active(caster, SpellKind.STATICFIELD)).isTrue();
  }

  @Test
  void aCloudPoisonsOnlyWhatItsCasterMayHarm() {
    var zombie = spawn(Zombie.class, -2.5);
    var cow = spawn(Cow.class, 1.5);
    lasting
        .auras()
        .cloud(
            caster,
            new Location(harness.world, -0.5, 64, 0.5),
            aura(SpellKind.SPORES),
            Harm.Blow.none().withPotion(PotionEffectType.POISON, 60, 0));

    lasting.tick();

    assertThat(zombie.hasPotionEffect(PotionEffectType.POISON)).isTrue();
    assertThat(cow.getActivePotionEffects()).isEmpty();
  }

  @Test
  void aVolleyIsTelegraphedThenLandsAWaveEachSecond() {
    var waves = new ArrayList<Integer>();
    lasting
        .strikes()
        .launch(
            caster,
            new Strikes.Target(SpellKind.HAILSTORM, new Location(harness.world, -5, 64, 0), 3),
            new Volleys.Plan(SECOND, 3, SECOND),
            (owner, at, wave) -> waves.add(wave));

    for (var tick = 0; tick < 5; tick++) {
      lasting.tick();
      harness.clock.advance(Duration.ofMillis(500));
    }
    assertThat(waves).containsExactly(0, 1);
    harness.clock.advance(SECOND);
    lasting.tick();

    assertThat(waves).containsExactly(0, 1, 2);
    assertThat(lasting.strikes().inFlight()).isZero();
  }

  @Test
  void aStrideStepsEveryTickUntilItRunsOut() {
    var steps = new int[1];
    lasting
        .strides()
        .start(caster, SpellKind.WALLCRAWL, Duration.ofSeconds(2), walker -> steps[0]++);

    lasting.tick();
    lasting.tick();
    harness.clock.advance(Duration.ofSeconds(2));
    lasting.tick();

    assertThat(steps[0]).isEqualTo(2);
    assertThat(lasting.strides().running(caster, SpellKind.WALLCRAWL)).isFalse();
  }

  /** One of everything a caster can leave running. */
  private int[] startEverything() {
    var acted = new int[1];
    lasting
        .auras()
        .following(caster, aura(SpellKind.STATICFIELD), (owner, at, index) -> acted[0]++);
    lasting
        .strikes()
        .launch(
            caster,
            new Strikes.Target(SpellKind.HAILSTORM, new Location(harness.world, -5, 64, 0), 3),
            new Volleys.Plan(Duration.ZERO, 1, Duration.ZERO),
            (owner, at, wave) -> acted[0]++);
    lasting.strides().start(caster, SpellKind.WALLCRAWL, SECOND, walker -> acted[0]++);
    return acted;
  }

  private void assertNothingRuns(int[] acted) {
    lasting.tick();
    assertThat(acted[0]).isZero();
    assertThat(lasting.auras().open()).isZero();
    assertThat(lasting.strikes().inFlight()).isZero();
    assertThat(lasting.strides().running()).isZero();
  }

  @Test
  void leavingEndsEverythingTheCasterStarted() {
    var acted = startEverything();

    listener.onQuit(
        new PlayerQuitEvent(caster, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));

    assertNothingRuns(acted);
  }

  @Test
  void silenceEndsEverythingTheCasterStarted() {
    var acted = startEverything();

    state.silences().start(caster.getUniqueId(), Duration.ofSeconds(10), harness.clock.instant());

    assertNothingRuns(acted);
  }

  @Test
  void aSealedWorldEndsEverythingTheCasterStarted() {
    var acted = startEverything();

    sealed.seal(harness.world);

    assertNothingRuns(acted);
  }

  @Test
  void shutdownEndsEverything() {
    var acted = startEverything();

    lasting.endAll();

    assertNothingRuns(acted);
  }

  private double scale() {
    return Objects.requireNonNull(caster.getAttribute(Attribute.SCALE)).getValue();
  }

  private void shrink(Duration lasts) {
    lasting.modifiers().apply(caster, SpellKind.PIXIE, HALF, lasts);
  }

  @Test
  void aShrinkIsRemovedWhenItRunsOutAndNeverStacks() {
    shrink(Duration.ofSeconds(30));
    shrink(Duration.ofSeconds(30));

    assertThat(scale()).isEqualTo(0.5);
    assertThat(lasting.modifiers().holds(caster, Attribute.SCALE, SpellKind.PIXIE)).isTrue();
    harness.clock.advance(Duration.ofSeconds(30));
    lasting.tick();

    assertThat(scale()).isEqualTo(1);
    assertThat(lasting.modifiers().holds(caster, Attribute.SCALE, SpellKind.PIXIE)).isFalse();
  }

  @Test
  void aShrinkIsRemovedWhenItsHolderLeavesDiesOrTheModuleStops() {
    shrink(Duration.ofSeconds(30));
    listener.onQuit(
        new PlayerQuitEvent(caster, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));
    assertThat(scale()).isEqualTo(1);

    shrink(Duration.ofSeconds(30));
    listener.onDeath(
        new EntityDeathEvent(caster, DamageSource.builder(DamageType.GENERIC).build(), List.of()));
    assertThat(scale()).isEqualTo(1);

    shrink(Duration.ofSeconds(30));
    lasting.endAll();
    assertThat(scale()).isEqualTo(1);
  }

  @Test
  void aShrinkEndsInASealedWorld() {
    shrink(Duration.ofSeconds(30));

    sealed.seal(harness.world);
    lasting.tick();

    assertThat(scale()).isEqualTo(1);
  }

  @Test
  void joiningStripsSpellModifiersACrashLeftButNothingElse() {
    var instance = Objects.requireNonNull(caster.getAttribute(Attribute.SCALE));
    instance.addModifier(
        new AttributeModifier(PIXIE_KEY, -0.5, AttributeModifier.Operation.MULTIPLY_SCALAR_1));
    var other = new NamespacedKey("thestorm", "skill_giant");
    instance.addModifier(
        new AttributeModifier(other, 0.25, AttributeModifier.Operation.MULTIPLY_SCALAR_1));

    listener.onJoin(new PlayerJoinEvent(caster, Component.empty()));

    assertThat(instance.getModifier(PIXIE_KEY)).isNull();
    assertThat(instance.getModifier(other)).isNotNull();
  }

  @Test
  void aCreatureWithoutTheAttributeIsASpellBug() {
    var cow = spawn(Cow.class, -3.5);

    assertThatThrownBy(() -> lasting.modifiers().apply(cow, SpellKind.PIXIE, HALF, SECOND))
        .isInstanceOf(IllegalStateException.class);
  }
}
