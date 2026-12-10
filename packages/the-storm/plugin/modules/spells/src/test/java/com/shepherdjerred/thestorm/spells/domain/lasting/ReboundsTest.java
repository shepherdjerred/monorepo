package com.shepherdjerred.thestorm.spells.domain.lasting;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Soul Link's share, Overcharge's arc and Repel's deflection through {@link Buffs}. */
final class ReboundsTest {

  private static final Instant NOW = Instant.parse("2026-09-25T12:00:00Z");
  private static final Instant LATER = NOW.plus(Duration.ofSeconds(15));
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID ZOMBIE = new UUID(0, 3);

  private final Buffs buffs = new Buffs();

  private void grant(UUID holder, String spell, Buffs.Hook hook) {
    buffs.grant(new Buffs.Buff(holder, holder, spell, List.of(hook), LATER));
  }

  private static Buffs.Hit hit(UUID victim, UUID attacker, double damage, boolean melee) {
    return new Buffs.Hit(victim, Optional.of(attacker), damage, melee, false);
  }

  @Test
  void aLinkPassesItsShareOfEveryHitToTheLinkedCreature() {
    grant(ALICE, "soullink", new Buffs.Hook.Share(ZOMBIE, 0.5));

    var resolution = buffs.resolve(hit(ALICE, BOB, 8, false), NOW);

    assertThat(resolution.damage()).isEqualTo(4);
    assertThat(resolution.reactions())
        .containsExactly(new Buffs.Reaction.Redirect(ALICE, ZOMBIE, 4));
  }

  @Test
  void passedDamageNeverPassesOnBetweenTwoLinkedCreatures() {
    grant(ALICE, "soullink", new Buffs.Hook.Share(BOB, 0.5));
    grant(BOB, "soullink", new Buffs.Hook.Share(ALICE, 0.5));

    var first = buffs.resolve(hit(ALICE, ZOMBIE, 8, true), NOW);
    var redirect = (Buffs.Reaction.Redirect) first.reactions().getFirst();
    var passed =
        buffs.resolve(
            new Buffs.Hit(redirect.target(), Optional.of(ALICE), redirect.damage(), false, true),
            NOW);

    assertThat(passed.damage()).isEqualTo(4);
    assertThat(passed.reactions()).isEmpty();
  }

  @Test
  void aShareWorksOnTopOfAHex() {
    grant(ALICE, "soullink", new Buffs.Hook.Share(ZOMBIE, 0.5));
    grant(ALICE, "hex", new Buffs.Hook.Vulnerable(1.5));

    var resolution = buffs.resolve(hit(ALICE, BOB, 4, false), NOW);

    assertThat(resolution.damage()).isEqualTo(3);
    assertThat(resolution.reactions())
        .containsExactly(new Buffs.Reaction.Redirect(ALICE, ZOMBIE, 3));
  }

  @Test
  void overchargeArcsFromTheNextMeleeHitOnceAndIsSpent() {
    grant(ALICE, "overcharge", new Buffs.Hook.Overcharge(3, 4, 6));

    var shot = buffs.resolve(hit(ZOMBIE, ALICE, 5, false), NOW);
    var swing = buffs.resolve(hit(ZOMBIE, ALICE, 5, true), NOW);
    buffs.commit(swing);
    var again = buffs.resolve(hit(ZOMBIE, ALICE, 5, true), NOW);

    assertThat(shot.reactions()).isEmpty();
    assertThat(swing.damage()).isEqualTo(5);
    assertThat(swing.reactions()).containsExactly(new Buffs.Reaction.Arc(ALICE, ZOMBIE, 3, 4, 6));
    assertThat(swing.consumed()).hasSize(1);
    assertThat(again.reactions()).isEmpty();
    assertThat(buffs.has(ALICE, "overcharge", NOW)).isFalse();
  }

  @Test
  void anArcNeverSetsOffAnotherArc() {
    grant(ALICE, "overcharge", new Buffs.Hook.Overcharge(3, 4, 6));

    var arc = buffs.resolve(new Buffs.Hit(ZOMBIE, Optional.of(ALICE), 4, true, true), NOW);

    assertThat(arc.inert(4)).isTrue();
    assertThat(buffs.has(ALICE, "overcharge", NOW)).isTrue();
  }

  @Test
  void repelDeflectsWhileItRunsAndCanBeRevoked() {
    grant(ALICE, "repel", new Buffs.Hook.Deflect());

    assertThat(buffs.deflects(ALICE, NOW)).isTrue();
    assertThat(buffs.deflects(BOB, NOW)).isFalse();
    assertThat(buffs.deflects(ALICE, LATER)).isFalse();
    assertThat(buffs.revoke(ALICE, "repel")).isTrue();
    assertThat(buffs.deflects(ALICE, NOW)).isFalse();
  }
}
