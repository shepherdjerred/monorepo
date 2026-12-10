package com.shepherdjerred.thestorm.spells.domain.lasting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Immunity, last stands, accrual bursts and smites: each acts once and never feeds itself. */
final class BuffHooksTest {

  private static final Instant NOW = Instant.parse("2026-01-01T00:00:00Z");
  private static final UUID HOLDER = UUID.randomUUID();
  private static final UUID CASTER = UUID.randomUUID();

  private final Buffs buffs = new Buffs();

  private Buffs.Buff buff(String spell, Buffs.Hook hook, Duration lasts) {
    return new Buffs.Buff(HOLDER, CASTER, spell, List.of(hook), NOW.plus(lasts));
  }

  @Test
  void anImmuneHolderTakesNothingUntilItEnds() {
    buffs.grant(buff("aegis", new Buffs.Hook.Immune(), Duration.ofSeconds(10)));

    assertThat(buffs.immune(HOLDER, NOW)).isTrue();
    assertThat(buffs.immune(CASTER, NOW)).isFalse();
    assertThat(buffs.immune(HOLDER, NOW.plusSeconds(10))).isFalse();
  }

  @Test
  void aHarmlessHolderDealsNothing() {
    buffs.grant(
        new Buffs.Buff(
            HOLDER,
            CASTER,
            "stasis",
            List.of(new Buffs.Hook.Immune(), new Buffs.Hook.Harmless()),
            NOW.plusSeconds(4)));

    assertThat(buffs.harmless(HOLDER, NOW)).isTrue();
    assertThat(buffs.immune(HOLDER, NOW)).isTrue();
    assertThat(buffs.harmless(HOLDER, NOW.plusSeconds(4))).isFalse();
  }

  @Test
  void aLastStandSavesFromALethalHitOnlyOnce() {
    var stand = new Buffs.Hook.LastStand(8, 80, 200);
    buffs.grant(buff("phoenix", stand, Duration.ofMinutes(10)));

    assertThat(buffs.lastStand(HOLDER, 5, 6, NOW)).as("not lethal").isEmpty();
    var rescue = buffs.lastStand(HOLDER, 6, 6, NOW).orElseThrow();
    assertThat(rescue.stand()).isEqualTo(stand);

    buffs.spend(rescue.buff());

    assertThat(buffs.lastStand(HOLDER, 20, 6, NOW)).as("spent").isEmpty();
    assertThat(buffs.has(HOLDER, "phoenix", NOW)).isFalse();
  }

  @Test
  void spendingAnOldRescueLeavesARecastStanding() {
    buffs.grant(buff("phoenix", new Buffs.Hook.LastStand(8, 0, 20), Duration.ofMinutes(10)));
    var old = buffs.lastStand(HOLDER, 30, 4, NOW).orElseThrow();
    buffs.grant(buff("phoenix", new Buffs.Hook.LastStand(8, 0, 20), Duration.ofMinutes(9)));

    buffs.spend(old.buff());

    assertThat(buffs.lastStand(HOLDER, 30, 4, NOW)).isPresent();
  }

  @Test
  void anAccrualAddsUpWhatItsHolderTakesAndBurstsAShareWhenItRunsOut() {
    buffs.grant(buff("deathmark", new Buffs.Hook.Accrue(0.4, 40, 0), Duration.ofSeconds(8)));

    buffs.accrue(HOLDER, 10, NOW);
    buffs.accrue(HOLDER, 5, NOW.plusSeconds(1));
    buffs.accrue(HOLDER, 0, NOW.plusSeconds(2));
    buffs.accrue(CASTER, 99, NOW.plusSeconds(2));

    var ended = buffs.expire(NOW.plusSeconds(8));
    var bursts = Buffs.bursts(ended);
    assertThat(bursts)
        .singleElement()
        .satisfies(burst -> {
          assertThat(burst.caster()).isEqualTo(CASTER);
          assertThat(burst.target()).isEqualTo(HOLDER);
          assertThat(burst.spell()).isEqualTo("deathmark");
          assertThat(burst.damage()).isEqualTo(6.0);
        });
    // The burst lands after the buff is gone: it adds to no tally.
    buffs.accrue(HOLDER, 6, NOW.plusSeconds(8));
    assertThat(Buffs.bursts(buffs.expire(NOW.plusSeconds(20)))).isEmpty();
  }

  @Test
  void aBurstIsCappedAndAnUntouchedMarkOwesNothing() {
    buffs.grant(buff("deathmark", new Buffs.Hook.Accrue(0.5, 10, 0), Duration.ofSeconds(8)));
    buffs.accrue(HOLDER, 100, NOW);

    assertThat(Buffs.bursts(buffs.expire(NOW.plusSeconds(8))))
        .singleElement()
        .extracting(Buffs.Burst::damage)
        .isEqualTo(10.0);

    buffs.grant(buff("deathmark", new Buffs.Hook.Accrue(0.5, 10, 0), Duration.ofSeconds(8)));
    assertThat(Buffs.bursts(buffs.expire(NOW.plusSeconds(8)))).isEmpty();
  }

  @Test
  void aMarkClearedByDeathOrLeavingOwesNothing() {
    buffs.grant(buff("deathmark", new Buffs.Hook.Accrue(0.4, 40, 0), Duration.ofSeconds(8)));
    buffs.accrue(HOLDER, 10, NOW);

    buffs.clear(HOLDER);

    assertThat(Buffs.bursts(buffs.expire(NOW.plusSeconds(8)))).isEmpty();
  }

  @Test
  void aSmitingHolderCallsOneBoltPerBuff() {
    buffs.grant(buff("stormlord", new Buffs.Hook.Smite(6), Duration.ofSeconds(30)));

    assertThat(buffs.smites(HOLDER, NOW)).containsExactly(new Buffs.Bolt(CASTER, "stormlord", 6));
    assertThat(buffs.smites(CASTER, NOW)).isEmpty();
    assertThat(buffs.smites(HOLDER, NOW.plusSeconds(30))).isEmpty();
  }

  @Test
  void hooksRejectNonsense() {
    assertThatThrownBy(() -> new Buffs.Hook.LastStand(0, 0, 0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Buffs.Hook.Accrue(0, 10, 0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Buffs.Hook.Accrue(1.5, 10, 0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Buffs.Hook.Smite(0)).isInstanceOf(IllegalArgumentException.class);
  }
}
