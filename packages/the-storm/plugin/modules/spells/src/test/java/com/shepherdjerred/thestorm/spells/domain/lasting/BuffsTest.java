package com.shepherdjerred.thestorm.spells.domain.lasting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class BuffsTest {

  private static final Instant NOW = Instant.parse("2026-09-25T12:00:00Z");
  private static final Instant LATER = NOW.plus(Duration.ofSeconds(20));
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID CAROL = new UUID(0, 3);

  private final Buffs buffs = new Buffs();

  private static Buffs.Buff self(UUID holder, String spell, Buffs.Hook... hooks) {
    return new Buffs.Buff(holder, holder, spell, List.of(hooks), LATER);
  }

  private static Buffs.Hit melee(UUID victim, UUID attacker, double damage) {
    return new Buffs.Hit(victim, Optional.of(attacker), damage, true, false);
  }

  @Test
  void thornsAnswerAMeleeHitOnTheirHolder() {
    buffs.grant(self(ALICE, "thornskin", new Buffs.Hook.Reflect(2, 0)));

    var resolution = buffs.resolve(melee(ALICE, BOB, 5), NOW);

    assertThat(resolution.damage()).isEqualTo(5);
    assertThat(resolution.reactions())
        .containsExactly(new Buffs.Reaction.Retaliate(ALICE, BOB, 2, 0));
  }

  @Test
  void aReflectedHitNeverReflectsAgain() {
    buffs.grant(self(ALICE, "thornskin", new Buffs.Hook.Reflect(2, 0)));
    buffs.grant(self(BOB, "thornskin", new Buffs.Hook.Reflect(2, 0)));

    var first = buffs.resolve(melee(ALICE, BOB, 5), NOW);
    var retaliate = (Buffs.Reaction.Retaliate) first.reactions().getFirst();
    var thorns =
        buffs.resolve(
            new Buffs.Hit(
                retaliate.target(),
                Optional.of(retaliate.caster()),
                retaliate.damage(),
                true,
                true),
            NOW);

    assertThat(first.reactions()).hasSize(1);
    assertThat(thorns.reactions()).isEmpty();
  }

  @Test
  void thornsIgnoreHitsThatAreNotMelee() {
    buffs.grant(self(ALICE, "thornskin", new Buffs.Hook.Reflect(2, 0)));

    var arrow = buffs.resolve(new Buffs.Hit(ALICE, Optional.of(BOB), 5, false, false), NOW);
    var fall = buffs.resolve(new Buffs.Hit(ALICE, Optional.empty(), 5, false, false), NOW);

    assertThat(arrow.inert(5)).isTrue();
    assertThat(fall.inert(5)).isTrue();
  }

  @Test
  void aWreathBurnsBothWhoItHitsAndWhoHitsIt() {
    buffs.grant(
        self(ALICE, "flamewreath", new Buffs.Hook.Reflect(0, 80), new Buffs.Hook.Ignite(80)));

    var struck = buffs.resolve(melee(ALICE, BOB, 3), NOW);
    var striking = buffs.resolve(melee(BOB, ALICE, 3), NOW);

    assertThat(struck.reactions()).containsExactly(new Buffs.Reaction.Retaliate(ALICE, BOB, 0, 80));
    assertThat(striking.reactions()).containsExactly(new Buffs.Reaction.Ignite(ALICE, BOB, 80));
  }

  @Test
  void aHexRaisesDamageFromEverySourceAndHexesDoNotStack() {
    buffs.grant(new Buffs.Buff(BOB, ALICE, "hex", List.of(new Buffs.Hook.Vulnerable(1.25)), LATER));
    buffs.grant(
        new Buffs.Buff(BOB, CAROL, "curse", List.of(new Buffs.Hook.Vulnerable(1.1)), LATER));

    var fall = buffs.resolve(new Buffs.Hit(BOB, Optional.empty(), 4, false, false), NOW);

    assertThat(fall.damage()).isEqualTo(5);
    assertThat(fall.reactions()).isEmpty();
  }

  @Test
  void castingAgainReplacesTheBuffAndExpiryDropsIt() {
    buffs.grant(self(ALICE, "thornskin", new Buffs.Hook.Reflect(2, 0)));
    buffs.grant(
        new Buffs.Buff(
            ALICE, ALICE, "thornskin", List.of(new Buffs.Hook.Reflect(3, 0)), NOW.plusSeconds(5)));

    assertThat(buffs.active(ALICE, NOW)).hasSize(1);
    assertThat(buffs.resolve(melee(ALICE, BOB, 1), NOW).reactions())
        .containsExactly(new Buffs.Reaction.Retaliate(ALICE, BOB, 3, 0));
    assertThat(buffs.expire(NOW.plusSeconds(5))).hasSize(1);
    assertThat(buffs.has(ALICE, "thornskin", NOW)).isFalse();
    assertThat(buffs.resolve(melee(ALICE, BOB, 1), NOW).inert(1)).isTrue();
  }

  @Test
  void clearingAHolderDropsOnlyTheirBuffs() {
    buffs.grant(self(ALICE, "thornskin", new Buffs.Hook.Reflect(2, 0)));
    buffs.grant(new Buffs.Buff(BOB, ALICE, "hex", List.of(new Buffs.Hook.Vulnerable(1.25)), LATER));

    assertThat(buffs.clear(ALICE)).hasSize(1);
    assertThat(buffs.holders()).containsExactly(BOB);
    buffs.clearAll();
    assertThat(buffs.holders()).isEmpty();
  }

  @Test
  void hooksRejectNumbersThatDoNothingOrHeal() {
    assertThatThrownBy(() -> new Buffs.Hook.Reflect(0, 0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Buffs.Hook.Ignite(0)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Buffs.Hook.Vulnerable(0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Buffs.Buff(ALICE, ALICE, "empty", List.of(), LATER))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
