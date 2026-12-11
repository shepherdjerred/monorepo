package com.shepherdjerred.thestorm.spells.domain.summon;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class RetinueTest {

  private static final Instant NOW = Instant.parse("2026-09-25T12:00:00Z");
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  private final Retinue retinue = new Retinue();
  private long next = 100;

  private Retinue.Summon summon(UUID caster, String spell, int seconds) {
    return new Retinue.Summon(
        new UUID(1, next++), caster, spell, NOW.plus(Duration.ofSeconds(seconds)));
  }

  @Test
  void aSpellsCapDismissesItsOldestSummonsOnly() {
    var first = summon(ALICE, "mirrorimage", 10);
    var second = summon(ALICE, "mirrorimage", 10);
    var golem = summon(ALICE, "earthguard", 60);
    retinue.admit(first, 2);
    retinue.admit(golem, 1);
    retinue.admit(second, 2);

    var dismissed = retinue.admit(summon(ALICE, "mirrorimage", 10), 2);

    assertThat(dismissed).containsExactly(first);
    assertThat(retinue.ownedBy(ALICE, "mirrorimage")).hasSize(2).doesNotContain(first);
    assertThat(retinue.of(golem.entity())).contains(golem);
  }

  @Test
  void aCasterKeepsAtMostEightSummonsInAll() {
    var oldest = summon(ALICE, "swarm", 10);
    retinue.admit(oldest, 5);
    for (var spell = 0; spell < Retinue.MAX_PER_CASTER - 1; spell++) {
      retinue.admit(summon(ALICE, "spell" + spell, 10), 1);
    }
    retinue.admit(summon(BOB, "swarm", 10), 5);

    var dismissed = retinue.admit(summon(ALICE, "sentinel", 10), 1);

    assertThat(dismissed).containsExactly(oldest);
    assertThat(retinue.ownedBy(ALICE)).hasSize(Retinue.MAX_PER_CASTER);
    assertThat(retinue.ownedBy(BOB)).hasSize(1);
  }

  @Test
  void summonsExpireAndLeaveWithTheirCaster() {
    var brief = summon(ALICE, "swarm", 5);
    var lasting = summon(ALICE, "earthguard", 60);
    var bobs = summon(BOB, "earthguard", 60);
    retinue.admit(brief, 3);
    retinue.admit(lasting, 1);
    retinue.admit(bobs, 1);

    assertThat(retinue.expire(NOW.plus(Duration.ofSeconds(5)))).containsExactly(brief);
    assertThat(retinue.releaseCaster(ALICE)).containsExactly(lasting);
    assertThat(retinue.release(bobs.entity())).contains(bobs);
    assertThat(retinue.release(bobs.entity())).isEmpty();
    assertThat(retinue.isEmpty()).isTrue();
  }

  @Test
  void shutdownReleasesEverySummon() {
    retinue.admit(summon(ALICE, "swarm", 5), 3);
    retinue.admit(summon(BOB, "swarm", 5), 3);

    assertThat(retinue.releaseAll()).hasSize(2);
    assertThat(retinue.all()).isEmpty();
  }

  @Test
  void aCapMustBeOneToEight() {
    assertThatThrownBy(() -> retinue.admit(summon(ALICE, "swarm", 5), 0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> retinue.admit(summon(ALICE, "swarm", 5), 9))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
