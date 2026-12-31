package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.time.Instant;
import java.util.Map;
import org.bukkit.Location;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class SpellHitCountingTest {

  private final Harness harness = new Harness();
  private final FakeProtection protection = new FakeProtection();
  private final Harm harm =
      harness.harm(new Guard(protection), new SpellState(), (_, _, _) -> false);
  private final GameCounters counters = new GameCounters(() -> Instant.EPOCH);
  private PlayerMock caster;
  private PlayerMock victim;

  @BeforeEach
  void setUp() {
    SpellHitCounts.count(harm.hits(), counters);
    caster = harness.server.addPlayer();
    victim = harness.server.addPlayer();
    // West of x = 0 is open wilderness, where PvP is allowed.
    caster.teleport(new Location(harness.world, -50, 64, 0));
    victim.teleport(new Location(harness.world, -48, 64, 0));
    protection.residents.add(caster.getUniqueId());
    protection.residents.add(victim.getUniqueId());
    counters.drain();
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private boolean strike(SpellKind kind, Harm.Blow blow) {
    return harm.of(kind).strike(caster, victim, blow);
  }

  private void cast(SpellKind kind) {
    harm.hits().cast(caster.getUniqueId(), kind.id());
  }

  private Map.Entry<GameCounters.Cell, Long> hits(SpellKind kind, long count) {
    var world = caster.getWorld().getName();
    return Map.entry(
        new GameCounters.Cell(GameCounter.SPELL_HITS, kind.id(), world, Instant.EPOCH), count);
  }

  @Test
  void aCastThatLandsCountsOnceHoweverOftenItLands() {
    cast(SpellKind.GUST);
    assertThat(strike(SpellKind.GUST, Harm.Blow.none().withFire(20))).isTrue();
    assertThat(strike(SpellKind.GUST, Harm.Blow.none().withFire(20))).isTrue();

    assertThat(counters.drain().counts()).containsOnly(hits(SpellKind.GUST, 1));
  }

  @Test
  void eachSpellIsMatchedToItsOwnCast() {
    cast(SpellKind.GUST);
    strike(SpellKind.ROAR, Harm.Blow.none().withFire(20));
    harm.strike(caster, victim, Harm.Blow.none().withFire(20));

    assertThat(counters.drain().counts()).isEmpty();
  }

  @Test
  void aBlowThatIsCancelledIsNotAHit() {
    cast(SpellKind.SPARK);

    assertThat(strike(SpellKind.SPARK, Harm.Blow.none().withDamage(4))).isFalse();
    assertThat(counters.drain().counts()).isEmpty();
  }

  @Test
  void aBlowThatLandsAfterItsCasterLeftNeedsNoOnlinePlayer() {
    cast(SpellKind.GUST);
    // Harm is not registered here, so the quit is not heard and the cast is still waiting.
    caster.disconnect();

    assertThat(strike(SpellKind.GUST, Harm.Blow.none().withFire(20))).isTrue();

    assertThat(counters.drain().counts()).containsOnly(hits(SpellKind.GUST, 1));
  }

  @Test
  void leavingDropsTheCastsStillWaiting() {
    harness.server.getPluginManager().registerEvents(harm, harness.plugin);
    cast(SpellKind.GUST);

    caster.disconnect();
    assertThat(strike(SpellKind.GUST, Harm.Blow.none().withFire(20))).isTrue();

    assertThat(counters.drain().counts()).isEmpty();
  }

  @Test
  void staffInVanishAreNotCounted() {
    PlayerVisibility.set(caster, true);
    cast(SpellKind.GUST);
    strike(SpellKind.GUST, Harm.Blow.none().withFire(20));

    assertThat(counters.drain().counts()).isEmpty();
    PlayerVisibility.set(caster, false);
  }
}
